/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// bookmarks.toml, mirrored into Places (docs/specs/bookmarks-file.md, Delivery slices 1 to 4:
// the mirror, Vimma's write-back, the outside write-back and `:bookmarks export`). One per app,
// started and fed by ConfigHost: it hands over config.toml's text after each read (inline tables,
// D2) and calls `tick` on each of its polls. The file is read beside config.toml's path (D1),
// settled (D15), checked by core's bookmarks-file.ts, and applied to each table's workspace
// folder in Places as one plan (D4-D6). A change made in Places to a mirrored folder (the Library,
// Sync, an import) is written to the file a second after its burst under `write_back = "all"`,
// the default, merged three ways with the file and the base (core's bookmarks-merge.ts,
// Behaviour 13), and put back from the file under "vimma" and "none" (Behaviour 14); one made from
// a private window is never written (Behaviour 12). A file with an error, or a missing file
// after one existed, pauses both directions (D9) until it reads again or `:bookmarks forget`
// (Behaviour 19); a run that deletes many bookmarks, or takes over a folder that has bookmarks
// the file lacks, asks first, and a yes approves those removals and no more (D14, Behaviour 18).
// Vimma's own bookmark keys in mirrored folders (host/bookmark-ops.mts, setMirroredFolders) edit
// the file first and Places after it (Behaviour 10, D18) under `[bookmarks] write_back = "all"`
// or "vimma", and refuse under "none" or in a private window (Behaviour 11, 12). A table whose
// folder already has bookmarks takes them into the file (D7). A bookmark put back three times in
// ten minutes pauses its table both ways (open question 2). Every edit and apply runs in
// ConfigHost's one queue (D11).

import {
  BOOKMARKS_FILE,
  MAX_BOOKMARKS_FILE_BYTES,
  inlineBookmarkTables,
  formatBase,
  formatBookmarksFileError,
  parseBase,
  planMirror,
  readBookmarks,
  tooManyRemoved,
  treeAsShown,
} from "../core/bookmarks-file.mjs";
import {
  MetaState,
  metaAfter,
  metaAsShown,
  normUrl,
  recordKeywords,
  whileApplying,
} from "../core/bookmarks-meta.mjs";
import { forgottenLocal, marksOutside, mergeOutside } from "../core/bookmarks-merge.mjs";
import { PLACES_ROOTS } from "../core/bookmarks.mjs";
import {
  PUT_BACK_TIMES,
  PUT_BACK_WINDOW_MS,
  baseAfterEdit,
  editBookmarks,
  locateInBase,
  notePutBacks,
  serialQueue,
} from "../core/bookmarks-edit.mjs";
import { describeBookmarksFile, exportBookmarks } from "../core/bookmarks-export.mjs";
import { VimmaHost } from "../host/VimmaHost.sys.mjs";
import {
  MIRRORED_REFUSAL,
  NONE_REFUSAL,
  PRIVATE_REFUSAL,
  setMirroredFolders,
} from "../host/bookmark-ops.mjs";
import { removeBookmarks } from "../host/bookmark-remove.mjs";
import { openUrl } from "../host/tab-ops.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";

import type {
  Base,
  BookmarksFileError,
  BookmarksSource,
  FileItem,
  FileKeyword,
  FileTable,
  MetaOp,
  MirrorOp,
  MirrorPlan,
  PlacesKeyword,
  PlacesMeta,
  PlacesNode,
  PlacesSeen,
  RunBase,
  WriteBack,
} from "../core/bookmarks-file.mjs";
import type { BookmarkChange, TreeNode } from "../core/bookmarks-edit.mjs";
import type { BookmarkletsSetting } from "../core/bookmarks.mjs";
import type { FileChange, FileChangeResult, FileWriter } from "../host/bookmark-ops.mjs";

const lazy = {} as Lazy<"clearTimeout" | "SearchService" | "setTimeout">;
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  // Firefox 158 has no Services.search; SearchHost.sys.mjs imports the module the same way.
  SearchService: "moz-src:///toolkit/components/search/SearchService.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** Prefs for tests: the settle (D15), the burst (D15) and the question's time (Behaviour 7). */
const SETTLE_PREF = "vimma.bookmarks.settleMs";
const BURST_PREF = "vimma.bookmarks.burstMs";
const ASK_PREF = "vimma.bookmarks.askMs";
const DEFAULT_SETTLE_MS = 500;
const DEFAULT_BURST_MS = 1000;
const DEFAULT_ASK_MS = 60_000;
/** A key held or typed as the question appears is not its answer (`y` on a page). */
const ASK_SETTLE_MS = 1000;
/** The base (D4), in the profile: the model both sides last agreed on, with guids. */
const BASE_FILE = "vimma-bookmarks.json";
/**
 * Where `:bookmarks export!` keeps the file it replaces, beside it (Behaviour 17): `.bak`, then
 * `.bak.2`, `.bak.3`, …, each a new file, so no backup ever replaces an older one.
 */
const BACKUP_FILE = `${BOOKMARKS_FILE}.bak`;
const BACKUP_NAME = /^bookmarks\.toml\.bak(?:\.([1-9]\d{0,8}))?$/;

/**
 * The bookmarks whose URL a private window gave or took a keyword or tag since the last applied
 * run (Behaviour 16), in the profile: a quit before that run keeps them for the next start.
 */
const PRIVATE_FILE = "vimma-bookmarks-private.json";
/** Why a file write was not made once the mirror had stopped; never shown. */
const STOPPED = "the mirror stopped";
/** The keywords a load notice names; the rest are counted (Behaviour 8). */
const SHOWN_KEYWORDS = 5;
/** Places events of a URL's keyword and tags, for every bookmark of the URL (Research). */
const META_EVENTS = ["bookmark-keyword-changed", "bookmark-tags-changed"];

/** The guid of Places' tags root, whose folders are the tags (Research). */
const PLACES_TAGS_ROOT = "tags________";

/** Places events that change a mirrored folder (PlacesEvent.webidl). */
const EVENTS = [
  "bookmark-added",
  "bookmark-removed",
  "bookmark-moved",
  "bookmark-title-changed",
  "bookmark-url-changed",
  // Sync's dedupe gives a local item the guid of the same item from another device (D6): the
  // run finds it again by its place and URL, and the base takes the new guid.
  "bookmark-guid-changed",
];

function places(): PlacesUtilsApi {
  return ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs").PlacesUtils;
}

/** IOUtils rejects with a DOMException named NotFoundError for a missing file. */
const notFound = (e: unknown) => (e as Thrown)?.name === "NotFoundError";

/**
 * The file a path names after its symbolic links (nsIFile's target follows the chain, also to
 * nothing), or the path itself when it is no link.
 */
function resolved(path: string) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(path);
  try {
    return file.isSymlink() ? file.target : path;
  } catch {
    return path;
  }
}

/**
 * What a polled file (config.toml, routes.toml, bookmarks.toml) looks like now: "missing" when
 * nothing is at the path, else the file a link resolves to, its type, time and size, and for a
 * regular file within `maxBytes` the digest of its text (hashed off the main thread). The time
 * and size alone miss a change that keeps both: the Nix store gives every file the time 1, so a
 * `home-manager switch` that repoints the link at a file of the same size looked unchanged, as
 * did `cp -p` and `rsync -t` (#1474; the Omarchy theme poll had the same gap, #1455). Only a
 * regular file is hashed (a FIFO would block); a digest that fails, as for a file without read
 * permission, says "unreadable", so that the reader is asked and says why.
 */
export async function fileSignature(path: string, maxBytes: number): Promise<string> {
  let info;
  try {
    info = await IOUtils.stat(path);
  } catch (e) {
    if (notFound(e)) return "missing";
    throw e;
  }
  const head = signatureHead(path, info);
  if (info.type !== "regular" || (info.size ?? 0) > maxBytes) return head;
  const digest = await IOUtils.computeHexDigest(path, "sha256").catch(() => "unreadable");
  return `${head}|${digest}`;
}

/**
 * fileSignature's part from the stat: the file a link resolves to, its type, time and size.
 */
export function signatureHead(
  path: string,
  info: { type?: string; lastModified?: number; size?: number },
) {
  return `${resolved(path)}|${info.type}|${info.lastModified}|${info.size}`;
}

/**
 * The SHA-256 of bytes already read, in hex, for a signature made from the read itself.
 */
export function hexDigest(bytes: Uint8Array) {
  const hash = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  hash.init(Ci.nsICryptoHash.SHA256);
  hash.update(bytes, bytes.length);
  return Array.from(hash.finish(false), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join(
    "",
  );
}

function sha256(text: string) {
  const bytes = new TextEncoder().encode(text);
  const hash = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  hash.init(Ci.nsICryptoHash.SHA256);
  hash.update(bytes, bytes.length);
  return hash.finish(true);
}

/**
 * A PlacesBookmark event: the fields read here (PlacesEvent.webidl).
 */
type BookmarkEvent = {
  type: string;
  guid: string;
  id?: number;
  parentGuid?: string;
  oldParentGuid?: string;
  source: number;
  isTagging?: boolean;
  itemType?: number;
  title?: string;
  url?: string;
  index?: number;
  keyword?: string;
  tags?: string[];
};

/**
 * One Places write of the mirror's own, as its event will show it (#1576).
 */
type OwnWrite = {
  added?: true;
  title?: string;
  url?: string;
  parentGuid?: string;
  index?: number;
};

/**
 * What starts a run, and what a `y` approved: `approved` is the number of removals the
 * question showed, `asked` what the run read when it asked; `vimma` is the run after one of
 * Vimma's own edits (D18), `adopted` what a takeover wrote to the file before this run (D7).
 * `outside` is the number of removals from the file a `y` to Behaviour 13's question approved;
 * `keepRemovals`, its `n` or no answer: the removals are put back from the file and the rest of
 * the change is written. `retried`: the
 * run after one whose apply failed (a second failure pauses).
 */
type RunHow = {
  trigger: "start" | "file" | "config" | "places" | "vimma";
  approved?: number;
  asked?: string;
  adopted?: string;
  outside?: number;
  keepRemovals?: boolean;
  retried?: boolean;
};

/**
 * Writes `path` in the edit queue (ConfigHost's writeFileNow): `compute` gets its text.
 */
type WriteFile = (
  path: string,
  compute: (text: string | null) => { text: string | null } | { error: string },
) => Promise<{ text: string | null } | { error: string; changed?: boolean }>;

/**
 * How a notice names who made a change (Behaviour 14): Firefox stands for every
 * DEFAULT-source change (the Library, the star, the menus, an add-on).
 */
function sourceName(source: number) {
  const S = places().bookmarks.SOURCES;
  if (source === S.SYNC || source === S.SYNC_REPARENT_REMOVED_FOLDER_CHILDREN) return "Sync";
  if (source === S.IMPORT) return "import";
  if (source === S.RESTORE) return "restore";
  return "Firefox";
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Who changed `tables` in a burst, for a notice or a question: "Sync", "Firefox", ….
 */
function whoChanged(burst: Map<string, Set<string>>, tables: readonly string[]) {
  const who: Set<string> = new Set();
  for (const t of tables) for (const w of burst.get(t) ?? []) who.add(w);
  return who.size ? [...who].join(", ") : "Firefox";
}

/** The URL of the bookmark line `line` of table `table`, or null. */
function urlAtLine(tables: FileTable[], table: string, line: number) {
  const walk = (items: FileItem[]): string | null => {
    for (const it of items) {
      if (it.kind === "bookmark" && it.line === line) return it.url;
      if (it.kind === "folder") {
        const u = walk(it.children);
        if (u) return u;
      }
    }
    return null;
  };
  const t = tables.find((x) => x.name === table);
  return t ? walk(t.children) : null;
}

/**
 * The hash of what the bookmarks file holds, for `:bookmarks forget`: bookmarks.toml's text, or
 * config.toml's inline tables alone (an unrelated config.toml edit changes nothing); "" when
 * there is no bookmarks file or it cannot be read.
 */
function contentHash(r: ReturnType<typeof readBookmarks> | null, fileText: string | null) {
  if (!r || r.from === null) return "";
  if (r.from === BOOKMARKS_FILE) return sha256(fileText ?? "");
  return sha256(JSON.stringify(r.tables));
}

type Ask = (
  win: BrowserWindow | null,
  question: string,
  yes: () => void,
  no: () => void,
) => (() => void) | null;

type BookmarksFileOptions = {
  configPath: () => string;
  basePath?: string;
  initComplete?: () => Promise<void>;
  say?: (text: string) => void;
  ask?: Ask;
  whenFree?: (fn: (win: BrowserWindow | null) => void) => () => void;
  showErrors?: (errors: BookmarksFileError[]) => void;
  mirrored?: (
    guids: ReadonlySet<string>,
    refusal: string,
    write: FileWriter | null,
    keepsOutside: boolean,
  ) => void;
  queue?: ReturnType<typeof serialQueue>;
  writeFile?: WriteFile;
  reloadConfig?: () => void;
  newDatabase?: () => boolean;
  privateNow?: () => boolean;
  confirm?: Ask;
  open?: (win: BrowserWindow, path: string) => void;
  privatePath?: string;
};

export class BookmarksFileImpl {
  declare configPath: () => string;
  declare basePath: string;
  declare initComplete: () => Promise<void>;
  declare say: (text: string) => void;
  declare ask: Ask;
  declare whenFree: (fn: (win: BrowserWindow | null) => void) => () => void;
  declare showErrors: (errors: BookmarksFileError[]) => void;
  declare mirrored: (
    guids: ReadonlySet<string>,
    refusal: string,
    write: FileWriter | null,
    keepsOutside: boolean,
  ) => void;
  declare edits: ReturnType<typeof serialQueue>;
  declare writeFile: WriteFile | null;
  declare reloadConfig: () => void;
  declare newDatabase: () => boolean;
  declare privateNow: () => boolean;
  /** How long a private window's hidden bookmark panel still counts; tests set it. */
  declare panelSettleMs: number;
  declare confirm: Ask;
  declare open: (win: BrowserWindow, path: string) => void;
  declare writeBack: WriteBack;
  declare freshDatabase: boolean;
  declare privateAdded: Set<string>;
  declare privateChanged: Set<string>;
  declare publicChanged: Set<string>;
  declare windowSeq: number;
  declare windowSeen: Map<string, number>;
  declare heldMarks: Set<string>;
  declare epoch: number;
  declare keptSaid: Set<string>;
  declare held: Set<string>;
  declare putBacks: Map<string, number[]>;
  declare eventTables: Map<string, string>;
  declare heldContent: string;
  declare writer: FileWriter;
  declare configText: string | null | undefined;
  declare bookmarklets: BookmarkletsSetting;
  declare base: Base | null | undefined;
  declare placesReady: boolean;
  declare ready: boolean;
  declare active: boolean;
  declare started: boolean;
  declare signature: string;
  declare settling: string | null;
  declare paused: {
    why: "error" | "missing" | "declined" | "failed";
    input: string;
    file?: string;
  } | null;
  declare lastInput: string;
  declare applying: boolean;
  declare applyingWrites: Map<string, OwnWrite[]>;
  declare burstTimer: number | null;
  declare settleTimer: number | null;
  declare burst: Map<string, Set<string>>;
  declare tableOf: Map<string, string>;
  declare cancelAsk: (() => void) | null;
  declare listener: ((events: unknown[]) => void) | null;
  declare errors: BookmarksFileError[];
  declare warnings: BookmarksFileError[];
  declare privatePath: string;
  declare startRead: Promise<void>;
  declare privateMeta: Map<string, number>;
  declare privateSaved: Promise<void>;
  declare metaListener: ((events: unknown[]) => void) | null;
  declare metaWarnings: BookmarksFileError[];
  declare keywordWaits: boolean;
  declare metaShown: PlacesMeta | null;
  declare treeShown: PlacesNode | null;
  declare treeShownAt: number;
  declare changeSeq: number;
  declare changesSeen: Map<string, { seq: number; seen: PlacesSeen }>;
  declare seenListener: ((events: unknown[]) => void) | null;

  /**
   * @param options
   *   `configPath`: config.toml's path, not its symlink's target (D1); `queue`: the one edit queue (D11); `writeFile`: an atomic write of a file in it,
   *   without which nothing is written back; `reloadConfig`: config.toml is read again after
   *   an edit of its inline tables; `newDatabase`: Places made a new database at this start
   *   (D17); `privateNow`: the change came from a private window (Behaviour 12); `confirm`: the y/N
   *   of a command the user typed (`:bookmarks export!`), in its window; `open`: shows the file
   *   in a tab; the rest default to
   *   the profile, Places and the most recent window, and are replaced by tests
   */
  constructor(options: BookmarksFileOptions) {
    this.configPath = options.configPath;
    this.basePath = options.basePath ?? PathUtils.join(PathUtils.profileDir, BASE_FILE);
    this.initComplete = options.initComplete ?? placesInitComplete;
    this.say = options.say ?? sayInRecentWindow;
    this.ask = options.ask ?? askInWindow;
    this.whenFree = options.whenFree ?? whenRecentWindowFree;
    this.showErrors = options.showErrors ?? (() => {});
    this.mirrored = options.mirrored ?? setMirroredFolders;
    /** The one queue of edits and applies (D11). */
    this.edits = options.queue ?? serialQueue();
    this.writeFile = options.writeFile ?? null;
    this.reloadConfig = options.reloadConfig ?? (() => {});
    this.newDatabase = options.newDatabase ?? placesDatabaseIsNew;
    this.panelSettleMs = PANEL_SETTLE_MS;
    this.privateNow = options.privateNow ?? (() => changeWindowIsPrivate(this.panelSettleMs));
    this.confirm = options.confirm ?? confirmInWindow;
    this.open = options.open ?? openInTab;
    /**
     * `[bookmarks] write_back` of the last config.toml that applied (Behaviour 9, D12).
     */
    this.writeBack = "all";
    /** Places made a new database at this start: the first run writes nothing back (D17). */
    this.freshDatabase = false;
    /** items added in a mirrored folder from a private window (Behaviour 12) */
    this.privateAdded = new Set();
    /** items changed there from a private window: put back, never written */
    this.privateChanged = new Set();
    /** items changed from a normal window: taken off the base's `local` */
    this.publicChanged = new Set();
    /** Counts the events above, so that a run forgets only what no event touched during it. */
    this.windowSeq = 0;
    /** each guid's last event in those sets, by `windowSeq` */
    this.windowSeen = new Map();
    /**
     * The marks the last run kept for the items it held (Design decision 24 of
     * bookmarks-tags-keywords.md): no new change of a private window's, so no new notice.
     */
    this.heldMarks = new Set();
    /** Counts the stops (deactivate): a run that began before one ends without writing. */
    this.epoch = 0;
    /** items the file cannot hold that a notice already named */
    this.keptSaid = new Set();
    /** tables paused both ways by the put-back loop guard */
    this.held = new Set();
    /** each put-back bookmark's times (notePutBacks) */
    this.putBacks = new Map();
    /** the table of each guid a burst's events named */
    this.eventTables = new Map();
    /** The bookmarks' content hash when the loop guard paused: a change of it lifts the pause. */
    this.heldContent = "";
    this.writer = (change) => this.edit(change);
    /**
     * config.toml's text as last read: undefined before ConfigHost's first read, null when the
     * file is missing. The first run waits for it, so inline tables are never read as gone.
     */
    this.configText = undefined;
    /**
     * `[bookmarks] bookmarklets` of the last config.toml that applied (D12, D13): a file with
     * errors, or one `:source <file>` loaded, allows nothing.
     */
    this.bookmarklets = "none";
    /** undefined until read from disk */
    this.base = undefined;
    /** Places' start-up is done (D17). */
    this.placesReady = false;
    /** The first run has been asked for; runs before it are not. */
    this.ready = false;
    /** Running: start() was called and stop() was not. */
    this.active = false;
    /** start() was called (ConfigHost's first window). */
    this.started = false;
    /** bookmarks.toml's stat at the last read; "" forces one */
    this.signature = "";
    /** a changed stat waiting to settle */
    this.settling = null;
    this.paused = null;
    /** what the last applied run read: the file, the settings */
    this.lastInput = "";
    /** A run is applying: Places events wait for its closing compare (D5). */
    this.applying = false;
    /**
     * What the running apply writes, by guid: its own events, told apart from a change that
     * races it, which still needs its window noted (#1576). A change to an item the apply also
     * writes is the apply's only when it is what the apply wrote.
     */
    this.applyingWrites = new Map();
    this.burstTimer = null;
    this.settleTimer = null;
    /** table → who changed it in the current burst */
    this.burst = new Map();
    /** each mirrored guid → its table */
    this.tableOf = new Map();
    /** closes the open (or waiting) question */
    this.cancelAsk = null;
    this.listener = null;
    this.errors = [];
    this.warnings = [];
    this.privatePath = options.privatePath ?? PathUtils.join(PathUtils.profileDir, PRIVATE_FILE);
    /**
     * Settles once the last start has read what the profile kept (the private marks, the base)
     * or has given up. A command that reads the marks waits for it: `active` is set at once,
     * but Places is ready only later, and the marks read before that would be empty.
     */
    this.startRead = Promise.resolve();
    /**
     * Each bookmark whose URL's keyword or tags a private window changed, by `windowSeq` (0: read
     * from the profile at start), until a run has applied its plan: core's `putBackGuids`.
     */
    this.privateMeta = new Map();
    /** The last write of privatePath, so writes land in order. */
    this.privateSaved = Promise.resolve();
    this.metaListener = null;
    /** What the last applied run said of keywords (Behaviours 6 and 7), kept in the status bar. */
    this.metaWarnings = [];
    /** A line's keyword is not set while another keyword is in its way (onMetaEvents). */
    this.keywordWaits = false;
    /** Places' keywords and tags as the last read showed them to a run (readPlaces). */
    this.metaShown = null;
    /** Places' tree as the last read showed it to a run, and `changeSeq` as that read began. */
    this.treeShown = null;
    this.treeShownAt = 0;
    /** Counts the tree's events (onChangeSeen); `changesSeen`: what each guid's said, and when. */
    this.changeSeq = 0;
    this.changesSeen = new Map();
    this.seenListener = null;
  }

  get path() {
    return PathUtils.join(PathUtils.parent(this.configPath()) ?? "/", BOOKMARKS_FILE);
  }

  /** Once, with ConfigHost's first window. */
  start() {
    if (this.started) return;
    this.started = true;
    this.activate();
  }

  activate() {
    if (this.active) return;
    this.active = true;
    trackBookmarkEditors();
    this.startRead = this.initComplete()
      .then(async () => {
        if (!this.active) return;
        try {
          this.freshDatabase = this.newDatabase();
        } catch (e) {
          console.warn("vimma: Places' database status unknown", e);
        }
        // Keys refuse and outside changes are watched from the start, before the first run:
        // a change made while a question waits, or the file is broken, is not lost (D9).
        await this.loadPrivate();
        if (!this.active) return;
        this.listenMeta();
        this.listenSeen();
        // Read once the events are followed: a change whose event is still to come is then
        // marked when it comes, whether or not this read has it (readPlaces).
        const at = this.changeSeq;
        const tree = await places()
          .promiseBookmarksTree("", { includeItemIds: true })
          .catch((e: unknown) => {
            console.warn("vimma: bookmarks not read at start", e);
            return null;
          });
        const shown = await this.readMeta().catch((e) => {
          console.warn("vimma: bookmark keywords and tags not read at start", e);
          return null;
        });
        if (!this.active) return;
        this.metaShown = shown;
        if (tree) this.showTree(tree as PlacesNode, at);
        const base = await this.loadBase();
        if (!this.active) return;
        this.follow(base);
        // Only now may config.toml's first read start the first run (maybeFirstRun): earlier,
        // it would run without the private marks the profile kept and with no keyword and tag
        // events followed.
        this.placesReady = true;
        this.maybeFirstRun();
      })
      .catch((e) => console.error("vimma: bookmarks.toml not mirrored at start", e));
  }

  /** The first run, once Places is ready and config.toml has been read once (D17). */
  maybeFirstRun() {
    if (this.ready || !this.active || !this.placesReady || this.configText === undefined) return;
    this.ready = true;
    this.enqueue({ trigger: "start" });
  }

  deactivate() {
    this.epoch++;
    this.active = false;
    this.ready = false;
    this.placesReady = false;
    for (const t of [this.burstTimer, this.settleTimer]) if (t !== null) lazy.clearTimeout(t);
    this.burstTimer = this.settleTimer = null;
    this.cancelAsk?.();
    this.unlisten();
    this.unlistenMeta();
    this.unlistenSeen();
    // The profile keeps the private marks for the next start (loadPrivate). New sets, not
    // emptied ones: a run still in flight holds the old ones, and must not read them as empty
    // and take what a private window changed for a change to write.
    this.privateMeta = new Map();
    this.metaWarnings = [];
    this.keywordWaits = false;
    this.metaShown = null;
    this.treeShown = null;
    this.treeShownAt = 0;
    this.changesSeen = new Map();
    this.mirrored(new Set(), MIRRORED_REFUSAL, null, false);
    this.held.clear();
    this.putBacks.clear();
    this.privateAdded = new Set();
    this.privateChanged = new Set();
    this.publicChanged = new Set();
    this.windowSeen = new Map();
    this.heldMarks = new Set();
    this.report([], []);
    this.signature = "";
    this.lastInput = "";
  }

  stop() {
    this.started = false;
    this.deactivate();
  }

  /**
   * `:bookmarks forget` (Behaviour 19): turns the mirror off, across restarts, until the
   * bookmarks file's content changes or a file appears again; Places keeps every bookmark it
   * has. The base keeps the hash of the content it was forgotten for, what is withheld, and the
   * items a private window made or changed (core's forgottenLocal), which no later run can put
   * back or tell apart: the table that takes their folder over again leaves them in Places.
   * @returns what to tell the user
   */
  forget(): Promise<string> {
    const off = ":bookmarks forget: bookmarks in a file are off";
    if (!this.active) return Promise.resolve(off);
    // After the start has read the marks a quit left (startRead): a forget before that would
    // list none of them, and drop the tables their items are known by.
    const run: Promise<string> = this.startRead.then(() => this.forgetNow(off));
    run.catch((e) => console.error("vimma: bookmarks base not dropped", e));
    return run;
  }

  /** The forget, once the start is over. `off`: what it says when the mirror stopped meanwhile. */
  forgetNow(off: string): Promise<string> {
    if (!this.active) return Promise.resolve(off);
    return this.edits.run(async () => {
      this.cancelAsk?.();
      this.burst.clear();
      this.held.clear();
      this.putBacks.clear();
      this.metaWarnings = [];
      this.keywordWaits = false;
      this.report([], []);
      const { text, problem } = await this.readFile();
      const r = problem
        ? null
        : readBookmarks({ file: text, config: this.configText ?? null, meta: true });
      this.paused = null;
      this.lastInput = "";
      // What a private window gave stays withheld for the run that starts the mirror again
      // (Behaviour 16), and what one made or changed in a mirrored folder stays listed, so that
      // the file does not take it when it takes the folder over again (Behaviour 12). The marks
      // of the changes no run has handled yet (the file is paused, or their burst has not run)
      // are read here, with the base that still knows the tables, and end with it: once the
      // base has no table, no event of these folders is followed. They are followed no more
      // before Places is read, so that every change the marks name is in what is read.
      const base = await this.loadBase();
      this.follow(null);
      const read = await this.readPlaces(false).catch((e) => {
        // Nothing is forgotten: the base stays, and its folders are followed again.
        this.follow(base);
        throw e;
      });
      const withheld = base?.withheld;
      // A folder a table of the file takes now is never listed; any other folder at the
      // toolbar's top a private window changed is, as an item elsewhere. A file that does not
      // read names no table, which lists more, never less: the merge and the plan skip a listed
      // folder once a table takes it.
      const local = forgottenLocal({
        base,
        places: read.tree,
        added: this.privateAdded,
        changed: this.privateChanged,
        normal: this.publicChanged,
        names: r?.tables.map((t) => t.name) ?? [],
        workspaces: WorkspaceStore.definitions.workspaces.map((d) => ({
          name: d.name,
          folder: d.bookmarksFolder ?? null,
        })),
      });
      const saved = await this.saveBase({
        version: 1,
        source: r?.from ?? base?.source ?? BOOKMARKS_FILE,
        tables: [],
        forgotten: contentHash(r, text),
        ...(local.length ? { local } : {}),
        ...(withheld ? { withheld } : {}),
      });
      // After the base, and only once the profile has it, so that a quit in between, or a base
      // that could not be written, leaves the marks for the stored base that still has its
      // tables. New sets, as a stop makes them: a run it overtook may hold the old ones.
      const marked = this.privateAdded.size + this.privateChanged.size > 0;
      if (saved) {
        this.privateAdded = new Set();
        this.privateChanged = new Set();
        this.publicChanged = new Set();
        if (marked) await this.savePrivate();
      }
      return `${BOOKMARKS_FILE} forgotten: Places keeps every bookmark; the mirror is off until the file changes`;
    });
  }

  /** The words `:bookmarks` takes while the mirror runs, for Tab. */
  words() {
    return this.active ? ["export", "export!", "forget"] : [];
  }

  /**
   * `:bookmarks export` and `:bookmarks export!` (Behaviour 17): Places' workspace folders
   * written as a new bookmarks.toml, then opened in a tab. An existing file is replaced only with
   * `!` and after a y/N that says what it holds; the old text is kept as bookmarks.toml.bak first,
   * so that nothing the file held is lost. Never from a private window, and never what one made
   * or changed (Behaviour 12, core's privateView). The
   * question is asked outside the edit queue and the export computed again inside it after a
   * `y`, from the file and Places as they are then (D11).
   * @param win  the window the command was typed in
   * @param replace  `export!`
   * @returns what to tell the user
   */
  async exportFile(win: BrowserWindow | null, replace: boolean): Promise<string> {
    if (!this.active) return ":bookmarks export: bookmarks in a file are off";
    if (win && isPrivate(win)) return PRIVATE_REFUSAL;
    if (!this.writeFile) return `${BOOKMARKS_FILE} cannot be written here; nothing exported`;
    // After the start has read the marks a quit left (startRead): an export before that would
    // read Places without them.
    await this.startRead;
    if (!this.active) return ":bookmarks export: bookmarks in a file are off";
    const first = await this.edits.run(() => this.exportNow(win, replace, null));
    if (!("ask" in first)) return this.afterExport(first);
    const answer: "yes" | "no" | "busy" = await new Promise((resolve) => {
      const close = this.confirm(
        win,
        first.ask,
        () => resolve("yes"),
        () => resolve("no"),
      );
      if (!close) resolve("busy");
    });
    if (answer === "busy") {
      return `another question is open; nothing exported (:bookmarks export! again after it)`;
    }
    if (answer === "no") return `${BOOKMARKS_FILE} kept as it is; nothing exported`;
    const again = await this.edits.run(() => this.exportNow(win, true, first.existing));
    if ("ask" in again) {
      return `${BOOKMARKS_FILE} changed meanwhile; nothing written (:bookmarks export! again)`;
    }
    return this.afterExport(again);
  }

  /**
   * What an export says, once the mirror's run of the new file has ended: said last, so a
   * notice of that run (a bookmarklet not added) never hides what was written and left out.
   */
  async afterExport(r: { said: string; wrote?: boolean }) {
    if (r.wrote) await this.settledRuns();
    return r.said;
  }

  /**
   * The export, in the edit queue. `confirmed`: the text of the file a `y` agreed to replace;
   * a file that holds anything else is asked about again.
   */
  async exportNow(
    win: BrowserWindow | null,
    replace: boolean,
    confirmed: string | null,
  ): Promise<{ said: string; wrote?: boolean } | { ask: string; existing: string }> {
    let backup: string | null = null;
    const writeFile = this.writeFile;
    if (!writeFile) return { said: `${BOOKMARKS_FILE} cannot be written here; nothing exported` };
    const { text: existing, problem } = await this.readFile();
    if (problem) return { said: `${BOOKMARKS_FILE} exists but is ${problem}; nothing exported` };
    // The base names the tables already mirrored, which the export must keep.
    await this.loadBase();
    // Keywords and tags are read with the tree (docs/specs/bookmarks-tags-keywords.md,
    // Behaviour 18): bookmarks that have any are written as inline tables, without what the
    // base withholds and what the marks say a private window gave since (Behaviour 16).
    // Only while the listener marks a private window's keywords and tags: the start the export
    // waited for attaches it, and with the mirror stopped since, the export leaves them all out.
    const read = await this.readPlaces(!!this.metaListener);
    const tree = read.tree;
    // Each table's folder as the mirror's first load of the file will find it (D6). Behaviour
    // 12: the base's list and the marks, read after Places so that they name every change a
    // private window made to what was read, keep those out of the text, as a run keeps them out
    // of its edits; an export is asked for in a normal window but reads all of Places.
    const r = exportBookmarks({
      places: tree,
      workspaces: WorkspaceStore.definitions.workspaces.map((d) => ({
        name: d.name,
        folder: d.bookmarksFolder ?? null,
      })),
      base: this.base,
      ...(read.meta ? { meta: read.meta } : {}),
      marks: {
        added: this.privateAdded,
        changed: this.privateChanged,
        normal: this.publicChanged,
        meta: this.privateMeta.keys(),
      },
    });
    if (!r.ok) return { said: r.error };
    const count = plural(r.bookmarks, "bookmark");
    if (existing !== null) {
      const holds = describeBookmarksFile(existing, { meta: true });
      if (!replace) {
        return { said: `${BOOKMARKS_FILE} exists (${holds}); :bookmarks export! replaces it` };
      }
      const plan = await this.backupPlan(existing);
      if (confirmed !== existing) {
        const keep = plan.path
          ? `keeping the old file as ${PathUtils.filename(plan.path)}`
          : `whose text is already in ${plan.same}`;
        return {
          ask: `replace ${BOOKMARKS_FILE} (${holds}) with ${count} from Firefox, ${keep}? y/N`,
          existing,
        };
      }
      // The old text in a backup of its own, right before the replace and only for one: if it
      // cannot be kept, nothing is replaced. A file that changed since the question is asked
      // about again, with no backup written.
      if ((await this.readFile()).text !== existing) return { ask: "changed", existing };
      if (plan.path) {
        const target = plan.path;
        const kept = await writeFile(target, (text) =>
          text === null
            ? { text: existing }
            : { error: `${PathUtils.filename(target)} appeared meanwhile; nothing replaced` },
        );
        if ("error" in kept) return { said: `${BOOKMARKS_FILE} not replaced: ${kept.error}` };
      }
      backup = plan.path ? PathUtils.filename(plan.path) : plan.same;
    }
    const w = await writeFile(this.path, (text) =>
      text === existing
        ? { text: r.text }
        : { error: `${BOOKMARKS_FILE} changed meanwhile; nothing written` },
    );
    if ("error" in w) return { said: w.error };
    // Behaviour 15: Places takes the names the file holds, so the first run finds both alike.
    const renamed = await this.renameInPlaces(r.renames);
    // Read now (after this task), not at the next poll.
    this.enqueue({ trigger: "file" });
    if (win && !win.closed) this.open(win, this.path);
    const tables = r.tables.map((t) => JSON.stringify(t.name));
    const shown = tables.length > 3 ? [...tables.slice(0, 3), `${tables.length - 3} more`] : tables;
    const out = [`${BOOKMARKS_FILE} written: ${count} in ${shown.join(", ") || "no table"}`];
    const left = [];
    const L = r.leftOut;
    if (L.outside) left.push(`${L.outside} outside workspace folders`);
    if (L.data) left.push(`${plural(L.data, "data: URL")}`);
    if (L.unholdable) left.push(`${L.unholdable} with a URL the file refuses`);
    if (L.deep) left.push(`${L.deep} deeper than 32 folders`);
    if (L.private) left.push(`${L.private} made or changed in a private window`);
    if (L.keywords) left.push(`${plural(L.keywords, "keyword")} the file refuses`);
    if (L.tags) left.push(`${plural(L.tags, "tag")} the file refuses`);
    if (left.length) out.push(`left out: ${left.join(", ")}`);
    if (renamed) out.push(`${renamed} renamed in Firefox to match`);
    if (backup) out.push(`the old file is ${backup}`);
    if (inlineBookmarkTables(this.configText ?? "").length) {
      out.push(`config.toml's [bookmarks.<name>] tables are now ignored`);
    }
    return { said: out.join("; "), wrote: true };
  }

  /**
   * Where `export!` keeps the text it replaces (M1 of its review): `same`, the newest backup
   * when that already holds `text` (nothing is written again), else `path`, a name beside the
   * file that no file has: one past the highest numbered backup. A backup is never replaced.
   */
  async backupPlan(
    text: string,
  ): Promise<{ path: string; same: null } | { path: null; same: string }> {
    const dir = PathUtils.parent(this.path) ?? "/";
    let newest = 0;
    let newestName = "";
    try {
      for (const child of await IOUtils.getChildren(dir)) {
        const name = PathUtils.filename(child);
        const m = BACKUP_NAME.exec(name);
        if (!m) continue;
        const n = m[1] ? Number(m[1]) : 1;
        if (n > newest) {
          newest = n;
          newestName = name;
        }
      }
    } catch (e) {
      if (!notFound(e)) throw e;
    }
    if (newest) {
      const at = PathUtils.join(dir, newestName);
      const info = await IOUtils.stat(at).catch(() => null);
      if (info?.type === "regular" && (info.size ?? 0) <= MAX_BOOKMARKS_FILE_BYTES) {
        const held = await IOUtils.readUTF8(at).catch(() => null);
        if (held === text) return { path: null, same: newestName };
      }
    }
    const name = newest ? `${BACKUP_FILE}.${newest + 1}` : BACKUP_FILE;
    return { path: PathUtils.join(dir, name), same: null };
  }

  /**
   * Gives Places' items the names an export wrote for them; an item gone meanwhile is skipped
   * (the mirror's run then finds it as it is). Returns how many were renamed.
   */
  async renameInPlaces(renames: readonly { guid: string; title: string }[]) {
    const B = places().bookmarks;
    let n = 0;
    this.applying = true;
    try {
      for (const { guid, title } of renames) {
        try {
          this.expectWrite(guid, { title });
          await B.update({ guid, title });
          n++;
        } catch (e) {
          console.warn("vimma: exported bookmark not renamed in Places", e);
        }
      }
    } finally {
      this.applying = false;
      this.applyingWrites.clear();
      this.burst.clear();
    }
    return n;
  }

  /** Settles once every run asked for so far has ended (and every other queued edit, D11). */
  settledRuns() {
    return this.edits.idle();
  }

  /**
   * config.toml was read (ConfigHost): its inline tables and the settings may have changed.
   * @param text  null: there is no config.toml
   * @param bookmarklets  of the last config.toml that applied
   * @param writeBack  of the last config.toml that applied; applies live
   */
  configRead(
    text: string | null,
    bookmarklets: BookmarkletsSetting = "none",
    writeBack: WriteBack = "all",
  ) {
    const first = this.configText === undefined;
    const changed = this.configText !== text || this.bookmarklets !== bookmarklets;
    this.configText = text;
    this.bookmarklets = bookmarklets;
    if (this.writeBack !== writeBack) {
      this.writeBack = writeBack;
      if (this.base !== undefined && this.active) this.follow(this.base);
    }
    if (first) this.maybeFirstRun();
    else if (this.ready && changed) this.enqueue({ trigger: "config" });
  }

  /**
   * ConfigHost's poll: reads bookmarks.toml once its stat is the same at two reads a settle
   * apart (D15). `force` (`:source`) reads it now.
   */
  async tick(force: boolean = false): Promise<void> {
    if (!this.ready) return;
    const now = await this.stat();
    if (force) {
      this.signature = now;
      this.settling = null;
      return this.enqueue({ trigger: "file" });
    }
    if (now === this.signature) {
      this.settling = null;
      return undefined;
    }
    if (this.settling !== now) {
      this.settling = now;
      if (this.settleTimer !== null) lazy.clearTimeout(this.settleTimer);
      const ms = Services.prefs.getIntPref(SETTLE_PREF, DEFAULT_SETTLE_MS);
      this.settleTimer = lazy.setTimeout(() => {
        this.settleTimer = null;
        this.settled(now).catch((e) => console.error("vimma: bookmarks.toml check failed", e));
      }, ms);
    }
    return undefined;
  }

  async settled(seen: string) {
    const now = await this.stat();
    if (now !== seen) {
      this.settling = null;
      return this.tick();
    }
    this.settling = null;
    this.signature = now;
    return this.enqueue({ trigger: "file" });
  }

  stat() {
    return fileSignature(this.path, MAX_BOOKMARKS_FILE_BYTES);
  }

  enqueue(how: RunHow): Promise<void> {
    return this.edits
      .run(() => (this.active ? this.run(how) : undefined))
      .catch((e) => console.error("vimma: bookmarks.toml run failed", e));
  }

  async loadBase() {
    if (this.base !== undefined) return this.base;
    try {
      this.base = parseBase(await IOUtils.readUTF8(this.basePath));
    } catch (e) {
      if (!notFound(e)) console.warn("vimma: bookmarks base unreadable; matching by path", e);
      this.base = null;
    }
    return this.base;
  }

  /**
   * Keeps `base` and saves it in the profile. A save that fails (a full disk) never stops the
   * change it follows (#1347): the base in memory is right, and the next save writes it whole;
   * a step left undone after a file write would leave an item in neither the file nor the base.
   * @returns whether it was saved
   */
  async saveBase(base: Base | null): Promise<boolean> {
    this.base = base;
    this.follow(base);
    try {
      if (!base) {
        await IOUtils.remove(this.basePath, { ignoreAbsent: true });
      } else {
        await IOUtils.writeUTF8(this.basePath, formatBase(base), {
          tmpPath: `${this.basePath}.tmp`,
        });
      }
      return true;
    } catch (e) {
      console.error("vimma: bookmarks base not saved; kept in memory until the next save", e);
      return false;
    }
  }

  /**
   * Keeps the keys' refusal (bookmark-ops) and the Places listener in step with the base; a
   * missing file's pause says how out of it.
   */
  follow(base: Base | null) {
    this.tableOf = new Map();
    for (const t of base?.tables ?? []) {
      this.tableOf.set(t.folder, t.name);
      for (const e of t.entries) this.tableOf.set(e.guid, t.name);
    }
    this.keys((base?.tables ?? []).map((t) => t.folder));
    if (base?.tables.length) this.listen();
    else this.unlisten();
  }

  /**
   * Tells the bookmark keys which folders are mirrored and how a change there goes now: written
   * through the file, or refused.
   */
  keys(folders: Iterable<string>) {
    const write = !this.paused && this.writable() ? this.writer : null;
    this.mirrored(new Set(folders), this.refusal(), write, !!write && this.writeBack === "all");
  }

  /** What a key refused in a mirrored folder says now (Behaviour 11, D9). */
  refusal() {
    const file = this.paused?.file ?? BOOKMARKS_FILE;
    if (this.paused?.why === "missing") {
      return `${file} is missing, so these bookmarks are paused: restore it, or :bookmarks forget`;
    }
    if (this.paused?.why === "error") {
      return `${BOOKMARKS_FILE} has errors, so these bookmarks are paused until it reads again`;
    }
    if (this.paused) return `${BOOKMARKS_FILE} is paused until the file changes; nothing written`;
    if (this.writeBack === "none") return NONE_REFUSAL;
    return MIRRORED_REFUSAL;
  }

  listen() {
    if (this.listener) return;
    this.listener = (events) => this.onEvents(events as BookmarkEvent[]);
    places().observers.addListener(EVENTS, this.listener);
  }

  unlisten() {
    if (!this.listener) return;
    places().observers.removeListener(EVENTS, this.listener);
    this.listener = null;
  }

  /**
   * A change to a mirrored folder starts a burst, written to the file (Behaviour 13) or put back
   * (Behaviour 14) a second after its last event. The mirror's own writes, and the startup
   * restore's (D17), start none.
   */
  onEvents(events: BookmarkEvent[]) {
    const S = places().bookmarks.SOURCES;
    let any = false;
    let freed = false;
    const named: Map<string, string> = new Map();
    const mine: BookmarkEvent[] = [];
    /** Every event of a mirrored folder, a paused table's too. */
    const mirrored: BookmarkEvent[] = [];
    for (const e of events) {
      if (e.isTagging || e.source === S.RESTORE_ON_STARTUP) continue;
      const table =
        this.tableOf.get(e.guid) ??
        (e.parentGuid ? this.tableOf.get(e.parentGuid) : undefined) ??
        (e.oldParentGuid ? this.tableOf.get(e.oldParentGuid) : undefined);
      if (e.type === "bookmark-guid-changed") {
        // A table's folder deduped against another device's has a guid no table knows: the run
        // finds it by its name at the toolbar's top (D6).
        if (table ? !this.held.has(table) : e.parentGuid === PLACES_ROOTS.toolbar) {
          any = true;
        }
        continue;
      }
      // A removal held for the keyword of a page that has no bookmark waits for that page to
      // get one (docs/specs/bookmarks-tags-keywords.md, Behaviour 6), anywhere in Places.
      if (!table) freed ||= this.keywordWaits && e.type === "bookmark-added";
      if (!table) continue;
      // An item that came into a mirrored folder is followed from now on, not only once a run
      // has stored it in the base: what is then put into it has a table too, and its window
      // is marked. The next base replaces these (follow).
      if (e.type !== "bookmark-removed") this.tableOf.set(e.guid, table);
      mirrored.push(e);
      if (this.held.has(table)) continue;
      any = true;
      named.set(e.guid, table);
      mine.push(e);
      const who = this.burst.get(table) ?? new Set();
      who.add(sourceName(e.source));
      this.burst.set(table, who);
    }
    // Which window made a change is marked before anything else, and whatever the mirror does
    // with changes now: while it is paused, before its first run, while a table is paused and
    // under every `write_back` value no run starts or none writes, but the run that goes on
    // later reads Places, and must know then which of it a private window made, and which of
    // those a normal window changed since.
    this.markWindows(this.applying ? mirrored.filter((e) => !this.ownWrite(e)) : mirrored);
    if (!any || this.paused || !this.ready) {
      if (this.paused) this.burst.clear();
      else if (freed && this.ready && !this.applying) this.queueBurst();
      return;
    }
    if (this.applying) {
      this.burst.clear();
      return;
    }
    // Only a burst that will be put back names its items for the loop guard.
    for (const [g, t] of named) this.eventTables.set(g, t);
    this.queueBurst();
  }

  /**
   * Behaviour 12: what is added or changed from a private window is never written; an addition
   * stays in Places only, a change is put back. The event names no window, so the window it
   * came from is the focused one, or the browser window that opened it (the Library, a
   * bookmark dialog). A later change from a normal window makes the item an ordinary one.
   * A change that lands during an apply waits for its closing compare, which reads Places and
   * must already know which of it a private window made, or it writes it (#1576).
   * @param theirs  the events of the mirrored folders that are not the mirror's own writes
   */
  markWindows(theirs: readonly BookmarkEvent[]) {
    const S = places().bookmarks.SOURCES;
    if (theirs.some((e) => e.source === S.DEFAULT)) {
      const isPrivate = this.privateNow();
      const marks = this.privateAdded.size + this.privateChanged.size;
      let marked = false;
      for (const e of theirs) {
        if (e.source !== S.DEFAULT || e.type === "bookmark-removed") continue;
        if (!isPrivate) {
          // Only a change to the item itself: a sort moves every bookmark of the folder, and a
          // folder made in a private window holds bookmarks no normal window touched.
          const own =
            e.itemType === places().bookmarks.TYPE_BOOKMARK &&
            (e.type !== "bookmark-moved" || e.parentGuid !== e.oldParentGuid);
          // A folder's new title replaces the one that was to be put back; the folder is not
          // taken off the list of what a private window made, since its contents stay local.
          if (!own && e.type === "bookmark-title-changed" && this.privateChanged.delete(e.guid)) {
            this.windowSeen.set(e.guid, ++this.windowSeq);
          }
          if (!own) continue;
          this.windowSeen.set(e.guid, ++this.windowSeq);
          this.publicChanged.add(e.guid);
          this.privateAdded.delete(e.guid);
          this.privateChanged.delete(e.guid);
          continue;
        }
        this.windowSeen.set(e.guid, ++this.windowSeq);
        this.publicChanged.delete(e.guid);
        if (e.type === "bookmark-added") this.privateAdded.add(e.guid);
        else if (!this.privateAdded.has(e.guid)) this.privateChanged.add(e.guid);
        marked = true;
      }
      // Kept in the profile at once, so a quit before the burst's run keeps them.
      if (marked || marks !== this.privateAdded.size + this.privateChanged.size) {
        this.savePrivate();
      }
    }
  }

  /** The run of a burst, a burst's time after its last event (D15). */
  queueBurst() {
    if (this.burstTimer !== null) lazy.clearTimeout(this.burstTimer);
    this.burstTimer = lazy.setTimeout(
      () => {
        this.burstTimer = null;
        this.enqueue({ trigger: "places" });
      },
      Services.prefs.getIntPref(BURST_PREF, DEFAULT_BURST_MS),
    );
  }

  /**
   * A URL's keyword or tags changed (docs/specs/bookmarks-tags-keywords.md): Places names every
   * bookmark of the URL, in or outside the mirrored folders, and a keyword that moves names the
   * bookmarks of the URL it left as well (Research). From a private window each one is marked, so
   * that the runs withhold what its URL got (Behaviour 16) until one has applied its plan; the
   * marks are kept in the profile at once, so a quit before that run keeps them. A change to a
   * mirrored bookmark starts a burst, whose run writes it to the file under `write_back = "all"`
   * (Behaviour 13) and puts an inline-table line's keyword and tags back under the other values
   * (Behaviour 14). So does a keyword change of any other bookmark
   * while a line's keyword is not set because another URL has it or its own URL has another
   * (Behaviour 6): the user removing that keyword in Firefox is what the line waits for. During
   * an apply no burst starts (as onEvents), but a private change is still marked: marking the
   * mirror's own write is harmless, since what a line names is never withheld. Changes from Sync
   * come with its source and are never private.
   */
  onMetaEvents(events: BookmarkEvent[]) {
    const S = places().bookmarks.SOURCES;
    let isPrivate: boolean | null = null;
    let marked = false;
    let any = false;
    let freed = false;
    for (const e of events) {
      if (e.isTagging || e.source === S.RESTORE_ON_STARTUP) continue;
      if (e.source === S.DEFAULT) {
        isPrivate ??= this.privateNow();
        if (isPrivate) {
          this.privateMeta.set(e.guid, ++this.windowSeq);
          marked = true;
        }
      }
      const table =
        this.tableOf.get(e.guid) ?? (e.parentGuid ? this.tableOf.get(e.parentGuid) : undefined);
      if (!table) freed ||= this.keywordWaits && e.type === "bookmark-keyword-changed";
      if (!table || this.held.has(table)) continue;
      any = true;
      this.eventTables.set(e.guid, table);
      const who = this.burst.get(table) ?? new Set();
      who.add(sourceName(e.source));
      this.burst.set(table, who);
    }
    if (marked) this.savePrivate();
    if ((!any && !freed) || this.paused || !this.ready || this.applying) {
      // A change during an apply waits for its closing compare (as onEvents).
      if (this.paused || this.applying) this.burst.clear();
      return;
    }
    this.queueBurst();
  }

  listenMeta() {
    if (this.metaListener) return;
    this.metaListener = (events) => this.onMetaEvents(events as BookmarkEvent[]);
    places().observers.addListener(META_EVENTS, this.metaListener);
  }

  unlistenMeta() {
    if (!this.metaListener) return;
    places().observers.removeListener(META_EVENTS, this.metaListener);
    this.metaListener = null;
  }

  /**
   * The private marks a quit left in the profile (PRIVATE_FILE); damaged or missing: none.
   */
  async loadPrivate() {
    // A save still writing (a deactivate soon after a mark) lands first.
    await this.privateSaved;
    try {
      const raw = JSON.parse(await IOUtils.readUTF8(this.privatePath)) as Record<
        string,
        unknown
      > | null;
      if (raw?.version !== 1) return;
      const list = (v: unknown) =>
        Array.isArray(v) ? v.filter((g): g is string => typeof g === "string") : [];
      for (const g of list(raw.guids)) this.privateMeta.set(g, 0);
      for (const g of list(raw.added)) this.privateAdded.add(g);
      for (const g of list(raw.changed)) this.privateChanged.add(g);
    } catch (e) {
      if (!notFound(e)) console.warn("vimma: private bookmark marks unreadable", e);
    }
  }

  /**
   * Writes the private marks to the profile, in order; none left: the file goes. `guids`: the
   * bookmarks whose keyword or tags a private window changed (privateMeta); `added` and `changed`:
   * the ones it made or changed (privateAdded, privateChanged), which a run that starts after a
   * quit must still keep out of the file (docs/specs/bookmarks-file.md, Behaviour 12).
   */
  savePrivate() {
    const guids = [...this.privateMeta.keys()];
    const added = [...this.privateAdded];
    const changed = [...this.privateChanged];
    const path = this.privatePath;
    this.privateSaved = this.privateSaved
      .then(() =>
        guids.length + added.length + changed.length
          ? IOUtils.writeUTF8(path, JSON.stringify({ version: 1, guids, added, changed }), {
              tmpPath: `${path}.tmp`,
            }).then(() => undefined)
          : IOUtils.remove(path, { ignoreAbsent: true }),
      )
      .catch((e) => console.error("vimma: private bookmark marks not saved", e));
    return this.privateSaved;
  }

  /**
   * Places' keywords and tags (core's PlacesMeta): every keyword, and the tags of every tagged
   * URL, also of one no bookmark has. promiseBookmarksTree leaves the tags folder out and gives a
   * bookmark one keyword of its URL, so both are read from the database.
   */
  async readKeywords(): Promise<PlacesKeyword[]> {
    const db = await places().promiseDBConnection();
    const rows = await db.executeCached(
      `SELECT k.keyword AS keyword, h.url AS url, k.post_data AS post_data
       FROM moz_keywords k JOIN moz_places h ON h.id = k.place_id`,
    );
    return rows.map((row) => ({
      keyword: String(row.getResultByName("keyword")),
      url: String(row.getResultByName("url")),
      postData: (row.getResultByName("post_data") as string | null) ?? null,
    }));
  }

  async readMeta(): Promise<PlacesMeta> {
    const db = await places().promiseDBConnection();
    const keywords = await this.readKeywords();
    const tags = new Map<string, string[]>();
    const rows = await db.executeCached(
      `SELECT t.title AS tag, h.url AS url
       FROM moz_bookmarks b
       JOIN moz_bookmarks t ON t.id = b.parent
       JOIN moz_bookmarks r ON r.id = t.parent
       JOIN moz_places h ON h.id = b.fk
       WHERE r.guid = :tags`,
      { tags: PLACES_TAGS_ROOT },
    );
    for (const row of rows) {
      const url = String(row.getResultByName("url"));
      const list = tags.get(url) ?? [];
      list.push(String(row.getResultByName("tag") ?? ""));
      tags.set(url, list);
    }
    return { keywords, tags };
  }

  /**
   * Places' tree and, when asked for, its keywords and tags, read together. Places commits a
   * change before it tells its observers (`keywords.insert` awaits a fetch of the URL's
   * bookmarks first, a bookmark's insert, rename or move a fetch of it or its folder), so a
   * private window's change may be read before markWindows or onMetaEvents marks it. While a
   * private window is in front as Places is read, as the event would judge it (privateNow), a
   * change to the tree since the last read that no event has confirmed (core's treeAsShown),
   * and a URL's keywords and tags that changed since the last read and that no mark covers
   * (core's metaAsShown), are read as the last read had them: a later run reads them with their
   * mark, or with no private window in front.
   */
  async readPlaces(meta: boolean): Promise<{ tree: PlacesNode; meta: PlacesMeta | null }> {
    const at = this.changeSeq;
    const before = this.privateNow();
    const read = (await places().promiseBookmarksTree("", { includeItemIds: true })) as PlacesNode;
    const metaRead = meta ? await this.readMeta() : null;
    const inFront = before || this.privateNow();
    const shownTree = this.treeShown;
    const tree = shownTree && inFront ? treeAsShown(read, shownTree, this.seenSince()) : read;
    this.showTree(tree, at);
    if (!metaRead) return { tree, meta: null };
    const shown = this.metaShown;
    const settled =
      shown && inFront ? metaAsShown(metaRead, shown, this.markedUrls(tree)) : metaRead;
    this.metaShown = settled;
    return { tree, meta: settled };
  }

  /**
   * `tree` is what a read that began at `at` showed: the next read compares with it, and only
   * the events since `at` confirm a change. A read that began before the last one's keeps that.
   */
  showTree(tree: PlacesNode, at: number) {
    if (at < this.treeShownAt) return;
    this.treeShown = tree;
    this.treeShownAt = at;
    for (const [g, { seq }] of this.changesSeen) if (seq <= at) this.changesSeen.delete(g);
  }

  /** What each guid's events said, for those with one since the last read began (treeAsShown). */
  seenSince() {
    const seen = new Map<string, PlacesSeen>();
    for (const [g, c] of this.changesSeen) if (c.seq > this.treeShownAt) seen.set(g, c.seen);
    return seen;
  }

  /**
   * Keeps what each tree event said of its item, whatever its folder or source, the mirror's
   * own writes included: an event confirms the value it names to treeAsShown. Followed from
   * activate on, with or without a table, so that no change is read unconfirmed for want of a
   * listener.
   */
  onChangeSeen(events: BookmarkEvent[]) {
    for (const e of events) {
      const said: PlacesSeen | null =
        e.type === "bookmark-added"
          ? {
              title: e.title ?? "",
              ...(e.url ? { url: e.url } : {}),
              ...(e.parentGuid !== undefined ? { parent: e.parentGuid } : {}),
              ...(e.index !== undefined ? { index: e.index } : {}),
            }
          : e.type === "bookmark-guid-changed"
            ? {
                known: true,
                ...(e.id !== undefined ? { id: e.id } : {}),
                ...(e.parentGuid !== undefined ? { parent: e.parentGuid } : {}),
              }
            : e.type === "bookmark-title-changed"
              ? { title: e.title ?? "" }
              : e.type === "bookmark-url-changed"
                ? { url: e.url ?? "" }
                : e.type === "bookmark-moved"
                  ? {
                      ...(e.parentGuid !== undefined ? { parent: e.parentGuid } : {}),
                      ...(e.index !== undefined ? { index: e.index } : {}),
                    }
                  : e.type === "bookmark-removed"
                    ? { removed: true }
                    : null;
      if (!said) continue;
      const seen = { ...this.changesSeen.get(e.guid)?.seen, ...said };
      this.changesSeen.set(e.guid, { seq: ++this.changeSeq, seen });
    }
  }

  listenSeen() {
    if (this.seenListener) return;
    this.seenListener = (events) => this.onChangeSeen(events as BookmarkEvent[]);
    places().observers.addListener(EVENTS, this.seenListener);
  }

  unlistenSeen() {
    if (!this.seenListener) return;
    places().observers.removeListener(EVENTS, this.seenListener);
    this.seenListener = null;
  }

  /**
   * The URLs (normUrl) of the bookmarks in `tree` whose keyword and tags the plan withholds for
   * a mark (its `putBackGuids`). Not those a private window added: the plan keeps such an item
   * out of the file, but does not withhold what its URL gets.
   */
  markedUrls(tree: PlacesNode) {
    const urls = new Set<string>();
    const stack = [tree];
    while (stack.length) {
      const n = stack.pop() as PlacesNode;
      const g = n.guid ?? "";
      const marked = this.privateMeta.has(g) || this.privateChanged.has(g);
      if (n.uri !== undefined && marked) urls.add(normUrl(n.uri));
      stack.push(...(n.children ?? []));
    }
    return urls;
  }

  /**
   * Notes a write the running apply is about to make, so that its event is told apart from a
   * change that races it (#1576). Places keeps 4096 characters of a title and a URL's href.
   */
  expectWrite(guid: string, write: OwnWrite) {
    const w = { ...write };
    if (w.title !== undefined) w.title = w.title.slice(0, 4096);
    if (w.url !== undefined) w.url = URL.parse(w.url)?.href ?? w.url;
    const list = this.applyingWrites.get(guid) ?? [];
    list.push(w);
    this.applyingWrites.set(guid, list);
  }

  /**
   * The event is one of the running apply's own writes (expectWrite); a removal always counts,
   * as no removal is put back or kept out of the file.
   */
  ownWrite(e: BookmarkEvent) {
    if (e.type === "bookmark-removed") return true;
    return (this.applyingWrites.get(e.guid) ?? []).some((w) => {
      switch (e.type) {
        case "bookmark-added":
          return !!w.added;
        case "bookmark-title-changed":
          return w.title !== undefined && e.title === w.title;
        case "bookmark-url-changed":
          return w.url !== undefined && e.url === w.url;
        case "bookmark-moved":
          return (
            w.parentGuid !== undefined &&
            e.parentGuid === w.parentGuid &&
            (w.index === undefined || e.index === w.index)
          );
        default:
          return false;
      }
    });
  }

  /**
   * Reads bookmarks.toml; null when it does not exist. Only a regular file is read (a FIFO
   * would block the queue), and never more than the limit, even if it grows meanwhile
   * (Behaviour 4).
   */
  async readFile(): Promise<{ text: string | null; problem: string | null }> {
    try {
      const info = await IOUtils.stat(this.path);
      if (info.type !== "regular") return { text: null, problem: "not a regular file; not read" };
      if ((info.size ?? 0) > MAX_BOOKMARKS_FILE_BYTES) {
        return { text: null, problem: "larger than 4 MiB; not read" };
      }
      const bytes = await IOUtils.read(this.path, { maxBytes: MAX_BOOKMARKS_FILE_BYTES + 1 });
      if (bytes.length > MAX_BOOKMARKS_FILE_BYTES) {
        return { text: null, problem: "larger than 4 MiB; not read" };
      }
      return { text: new TextDecoder().decode(bytes), problem: null };
    } catch (e) {
      if (notFound(e)) return { text: null, problem: null };
      throw e;
    }
  }

  /**
   * Sets the errors and warnings the status bar keeps, and logs a change of them.
   */
  report(errors: BookmarksFileError[], warnings: BookmarksFileError[]) {
    warnings = [...warnings, ...this.metaWarnings, ...this.holdWarnings()];
    const key = JSON.stringify([errors, warnings]);
    if (key !== JSON.stringify([this.errors, this.warnings])) {
      if (errors.length) {
        console.error(
          `vimma: bookmarks paused: ${errors.length} error(s):\n  ${errors
            .map(formatBookmarksFileError)
            .join("\n  ")}`,
        );
      }
      if (warnings.length) {
        console.warn(`vimma: ${warnings.map(formatBookmarksFileError).join("\n  ")}`);
      }
    }
    this.errors = errors;
    this.warnings = warnings;
    this.showErrors([...errors, ...warnings]);
  }

  /** The status bar's line for each table the put-back loop guard paused (open question 2). */
  holdWarnings() {
    return [...this.held].map((t) => ({
      file: BOOKMARKS_FILE,
      line: 0,
      message: `${JSON.stringify(t)} paused both ways: a bookmark was put back ${PUT_BACK_TIMES} times in ${
        PUT_BACK_WINDOW_MS / 60_000
      } minutes (another device changing it back?); edit the file to go on`,
    }));
  }

  /**
   * Pauses for a missing file (D9): the bookmarks file, or config.toml holding the inline
   * tables, existed and is gone; nothing is deleted.
   */
  pauseMissing(file: string, input: string, warnings: BookmarksFileError[]) {
    if (this.paused?.why !== "missing") this.say(`${file} is missing; bookmarks paused`);
    this.paused = { why: "missing", input, file };
    this.report([], warnings);
    this.follow(this.base ?? null);
  }

  /**
   * One run (D4, D5): reads the bookmarks file and Places; under `write_back = "all"` first writes
   * Places' outside changes to the file, merged three ways (Behaviour 13); then plans, asks when it
   * must, applies, and ends with one more compare, so that a change that landed during the apply
   * is handled then. Runs one at a time (enqueue).
   */
  async run(how: RunHow): Promise<void> {
    if (!this.ready) return;
    // Who changed what since the last run (Behaviour 14), taken now, so that a change that lands
    // during this run is named by the run that writes it.
    const burst = new Map(this.burst);
    this.burst.clear();
    const eventTables = new Map(this.eventTables);
    this.eventTables.clear();
    // The marks of this run: the sets as they are while the mirror runs, and as a stop left
    // them (deactivate makes new ones), so that the run never reads them emptied.
    const marks: Marks = {
      added: this.privateAdded,
      changed: this.privateChanged,
      normal: this.publicChanged,
      meta: this.privateMeta,
      seen: this.windowSeen,
    };
    // A run that the mirror's stop overtook writes nothing more: not the file, Places or the
    // base, and it clears no mark. The profile keeps the marks for the next start.
    const epoch = this.epoch;
    const live = () => this.epoch === epoch;
    // What a private window touched until now: cleared once this run has handled it.
    const privateSeen = [...marks.added, ...marks.changed, ...marks.normal];
    const privateMetaSeen = [...marks.meta.keys()];
    const seenBefore = this.windowSeq;
    let base = await this.loadBase();
    let { text: fileText, problem } = await this.readFile();
    if (!live()) return;
    let configText = this.configText ?? null;
    const bookmarklets = this.bookmarklets;
    const readAll = (): ReturnType<typeof readBookmarks> =>
      problem
        ? {
            from: "bookmarks.toml" as const,
            tables: [],
            errors: [{ file: BOOKMARKS_FILE, line: 0, message: problem }],
            warnings: [],
          }
        : readBookmarks({ file: fileText, config: configText, meta: true });
    let r = readAll();
    const source = r.from;
    const inputOf = () =>
      JSON.stringify([
        source,
        fileText === null ? "" : sha256(fileText),
        source === "config.toml" && configText !== null ? sha256(configText) : "",
        bookmarklets,
      ]);
    let input = inputOf();

    // `:bookmarks forget` holds, across restarts, until the bookmarks' content changes or a
    // file appears again (Behaviour 19); then the run is a first load.
    if (base?.forgotten !== undefined) {
      if (source === null || contentHash(problem ? null : r, fileText) === base.forgotten) {
        this.report([], r.warnings);
        return;
      }
      // A first load, still withholding what a private window gave (Behaviour 16) and keeping
      // what one made out of the file (Behaviour 12).
      base = restOf(base, source);
    }
    // D9: a missing file after one existed is a pause, never "delete every bookmark".
    // A base without tables keeps only what is withheld or local: nothing of the file is
    // mirrored.
    const mirroring = !!base?.tables.length || !(base?.withheld || base?.local?.length);
    if (!problem && fileText === null && base?.source === BOOKMARKS_FILE && mirroring) {
      this.pauseMissing(BOOKMARKS_FILE, input, r.warnings);
      return;
    }
    if (
      !problem &&
      fileText === null &&
      base?.source === "config.toml" &&
      configText === null &&
      mirroring
    ) {
      this.pauseMissing("config.toml", input, r.warnings);
      return;
    }
    if (source === null && !base) {
      this.paused = null;
      this.report([], r.warnings);
      this.follow(null);
      return;
    }
    if (r.errors.length) {
      // config.toml that does not parse says so itself; it pauses only inline tables in use.
      if (source === "config.toml" && base?.source !== "config.toml") {
        this.report([], r.warnings);
        return;
      }
      this.paused = { why: "error", input };
      this.report(r.errors, r.warnings);
      this.follow(base);
      return;
    }
    this.report([], r.warnings);
    // Behaviour 7: no answer, or no, holds both ways until the file (or its settings) change.
    if (
      this.paused?.why === "declined" &&
      this.paused.input === input &&
      how.approved === undefined
    ) {
      return;
    }
    let approved: number | null = how.approved ?? null;
    if (how.asked !== undefined && how.asked !== input) approved = null; // changed: ask again
    const wasPaused = this.paused;
    if (
      !wasPaused &&
      how.trigger !== "places" &&
      how.trigger !== "start" &&
      how.trigger !== "vimma" &&
      approved === null &&
      base &&
      this.lastInput === input
    ) {
      return; // D5: nothing changed on the file's side since the last run
    }
    // The file changed from outside Vimma: a table the loop guard paused goes on (open
    // question 2), its edit being the user's answer.
    let content = contentHash(r, fileText);
    if (
      (how.trigger === "file" || how.trigger === "config") &&
      this.held.size &&
      content !== this.heldContent
    ) {
      this.held.clear();
      this.putBacks.clear();
      this.report([], r.warnings);
    }

    // Behaviour 13: Places' outside changes go to the file first, so the plan below finds the
    // file, the base and Places in agreement on them.
    let outside: Awaited<ReturnType<BookmarksFileImpl["writeOutside"]>> | undefined;
    // Behaviour 8 names the keywords set that the last run's base did not record as the file's.
    // Read before the merge, whose base has already lost the ones Places no longer holds.
    const fileHad = new Set((base?.fileKeywords ?? []).map((k) => `${k.url}\0${k.keyword}`));
    if (this.writeBack === "all" && this.writeFile && base && source) {
      const text = source === BOOKMARKS_FILE ? fileText : configText;
      outside = await this.writeOutside(source, base, how, input, burst, text ?? "", marks, live);
      if (!outside || !live()) return;
      if (outside.written !== null) {
        if (source === BOOKMARKS_FILE) fileText = outside.written;
        else configText = outside.written;
        r = readAll();
        input = inputOf();
        content = contentHash(r, fileText);
      }
      if (!outside.putBack) base = outside.base;
    }
    // Without a merge (`write_back` is not "all") the list stays as it is: a paused table's
    // items are still there, and the merge that reads them again must know them. The plan
    // leaves every listed item as it is, with all it holds, whether or not a merge named them
    // in `keep`: a table that takes a folder over writes what the folder holds to the file.
    const local = outside ? outside.merge.local : (base?.local ?? []);
    const keep = outside ? outside.merge.keep : [];
    // Behaviour 16: the merge and the plan withhold the same bookmarks' URLs.
    const putBackGuids = outside?.putBackGuids ?? new Set([...marks.changed, ...marks.meta.keys()]);

    const tables = r.tables;
    const PU = places();
    const ws = WorkspaceStore.definitions.workspaces.map((d) => ({
      name: d.name,
      folder: d.bookmarksFolder ?? null,
    }));
    /** Places as the last plan read it, outside the mirrored folders as the run leaves it. */
    let lastRead: PlacesNode | null = null;
    /**
     * @param read  Places as already read; read now when absent
     */
    const plan = async (
      from: RunBase | null,
      ok: number | null,
      read?: { tree: PlacesNode; meta: PlacesMeta | null },
    ) => {
      const now = read ?? (await this.readPlaces(true));
      lastRead = now.tree;
      // The marks as they are once Places is read, so that a private window's change landing
      // while it was read is withheld too, by the takeover's lines as by the plan. The closing
      // compare also withholds for the marks made during the apply, which it would otherwise
      // put back as a divergence.
      const guids = new Set([...putBackGuids, ...marks.changed, ...marks.meta.keys()]);
      return planMirror({
        tables,
        base: from,
        places: now.tree,
        workspaces: ws,
        bookmarklets,
        approved: ok,
        hold: this.held,
        keep,
        local,
        makeGuid: () => PU.history.makeGuid(),
        ...(now.meta ? { meta: now.meta, putBackGuids: guids } : {}),
      });
    };
    // After a merge, the plan reads Places as the merge did. Reading it again would show a change
    // that landed since (Sync) as a divergence from the file and put it back, where Behaviour 13
    // writes it: the closing compare below finds it instead, and the next run merges it (#1365).
    let p = await plan(base, approved, outside && !outside.putBack ? outside.read : undefined);
    if (!live()) return;
    // D7: a table taking over a folder writes the folder's bookmarks the file lacks to the file,
    // then reads it again; what the file cannot hold is still asked about. With their keywords
    // and tags under "all" only (docs/specs/bookmarks-tags-keywords.md, Behaviour 15): under
    // "vimma" they are URL strings, and Places keeps their keywords and tags.
    // Not on a new Places database's first run, which writes nothing of Places' back (D17).
    const fresh = how.trigger === "start" && this.freshDatabase;
    if (p.adopt.length && !how.adopted && source && this.writable()) {
      const items = p.adopt.map((a) => ({
        table: a.table,
        items: a.items.map(({ names, url, from }) => ({ names, url, ...(from ? { from } : {}) })),
      }));
      const adopted = await this.adopt(
        source,
        this.writeBack === "all" && !fresh ? p.adopt : items,
      );
      if (!live()) return;
      if (adopted) return this.run({ ...how, adopted });
    }
    // Behaviour 15: what the table's first run with keywords and tags finds in Places for its
    // URL-string lines, written once the plan is applied. The closing compare's plan, whose
    // base knows them, has none.
    const adoptMeta = p.adoptMeta;
    if (p.ask) {
      // What the plan withholds, and knows no more, is kept while the question waits.
      if (base) await this.saveBase(this.withWithheld({ ...base, tables: p.base.tables }, p.base));
      this.paused = { why: "declined", input };
      this.follow(base);
      this.question(p.ask, p.removing, input);
      return;
    }
    // The folders this run mirrors are mirrored for the keys before Places changes: a key pressed
    // during the apply is refused there, or queued behind this run to go through the file.
    this.keys([...(base?.tables ?? []).map((t) => t.folder), ...p.links.map((l) => l.folder)]);
    let failed = false;
    const metaDone: MetaDone = { set: [], rounds: [], taken: [], removed: [] };
    const file = (source ?? BOOKMARKS_FILE) as BookmarksSource;
    /** A plan's writes; returns the base's record of the file's keywords after them. */
    const applyPlan = async (q: MirrorPlan) => {
      // The file's keywords that go, before the bookmark writes: Firefox moves a bookmark's
      // keywords with its URL and drops them with a URL's last bookmark, so none of the
      // file's is left where a write could take it along (Behaviour 10).
      const first = q.metaOps.filter((o) => o.op === "removeKeyword");
      const rounds = metaDone.rounds.length;
      try {
        const gone = await this.applyMeta(first, file, metaDone, q.ownKeywords);
        // A keyword removed here is the file's no more: given to the same URL again before the
        // bookmark writes, it is the user's, and holds that URL's last bookmark (Design
        // decision 5).
        const own = q.ownKeywords.filter((k) => !gone.removed.includes(k.keyword));
        metaDone.removed.push(...gone.removed);
        await this.apply(q.ops, own);
        // Not the plan's own record, which counts on every write going as planned: the
        // keywords the file had before the writes, where Places still holds them.
        const record = await this.keywordsBorneOut(own);
        const rest = q.metaOps.filter((o) => o.op !== "removeKeyword");
        return recordKeywords(record, await this.applyMeta(rest, file, metaDone, record ?? []));
      } finally {
        // One plan's keyword and tag writes are one round for the loop guard.
        const mine = metaDone.rounds.splice(rounds).flat();
        if (mine.length) metaDone.rounds.push(mine);
      }
    };
    // Before a plan that writes keywords or tags, the base a run that stops keeps (Design
    // decision 5) is stored, as it is when the merge wrote the file: Firefox may quit after the
    // file's keyword left a URL and before it is set again, and a base that still names it
    // there, or the base from before the merge, would read that as a removal in Firefox, which
    // the next merge writes over the line. A failed apply's next run merges from it too.
    const applying = outside && !outside.putBack ? whileApplying(outside.base, p.metaOps) : base;
    if (outside && !outside.putBack && p.metaOps.length) {
      if (outside.written === null || applying !== outside.base) {
        await this.saveBase(applying as Base);
        if (!live()) return;
      }
    }
    let fileKeywords: FileKeyword[] | undefined;
    try {
      fileKeywords = await applyPlan(p);
    } catch (e) {
      console.warn("vimma: bookmarks.toml apply failed; trying again from Places as it is", e);
      failed = true;
      // The plan's record counts on every write. What the file had set and Places still
      // holds, and what this apply set before it stopped, is the file's: a keyword whose
      // removal failed would otherwise be taken for the user's, and hold its own line.
      const set = metaDone.set.flatMap((o) =>
        o.op === "setKeyword" ? [{ keyword: o.keyword, url: o.url }] : [],
      );
      const own = p.ownKeywords.filter((k) => !metaDone.removed.includes(k.keyword));
      fileKeywords = await this.keywordsBorneOut([...own, ...set]);
    }
    const next: Base = this.withWithheld(
      {
        version: 1,
        source: (source ?? base?.source ?? BOOKMARKS_FILE) as Base["source"],
        tables: p.base.tables,
        ...(local.length ? { local } : {}),
      },
      { ...p.base, fileKeywords },
    );
    // D5: the closing compare, against what this run made (and Sync racing an apply: one more
    // try from the new state). What landed meanwhile is an outside change, asked about like any.
    if (!live()) return;
    const again = await plan(next, null);
    if (!live()) return;
    // Under "all", what landed during the apply is an outside change to write, never one to put
    // back (which would delete a bookmark just made): the next run merges it. After an apply that
    // failed part way the base stays what the merge saved, so what did land reads as agreement in
    // that run, not as removals from the file; a second failure in a row pauses, so a plan that
    // cannot be applied does not keep the queue busy. The run after a failed apply merges what
    // landed the same way: putting it back there would upload the revert to Sync (#1368).
    const merging = !!outside && !outside.putBack;
    // A URL-string line's keyword or tags that changed during the apply: the closing compare's
    // base takes them as they are, so the merge of the next run, from this run's own base, is
    // what writes them (Behaviour 13).
    const rerun =
      merging &&
      (failed || again.ops.length > 0 || again.ask !== null || again.outsideMeta.length > 0);
    if (merging && failed && how.retried) {
      console.error("vimma: bookmarks.toml apply failed twice; paused");
      this.paused = { why: "failed", input: "" };
      this.follow(base);
      this.say(`${BOOKMARKS_FILE}: bookmarks could not be applied; paused until a change`);
      return;
    }
    if (!rerun && again.ask) {
      this.paused = { why: "declined", input };
      await this.saveBase(next);
      this.question(again.ask, again.removing, input);
      return;
    }
    let fileKeywordsAgain = again.base.fileKeywords;
    if (!rerun && (again.ops.length || again.metaOps.length)) {
      try {
        fileKeywordsAgain = await applyPlan(again);
      } catch (e) {
        if (failed) {
          console.error("vimma: bookmarks.toml apply failed twice; paused", e);
          this.paused = { why: "failed", input: "" };
          this.follow(base);
          this.say(`${BOOKMARKS_FILE}: bookmarks could not be applied; paused until a change`);
          return;
        }
      }
    }
    const touched = new Set(rerun ? p.touched : [...p.touched, ...again.touched]);
    // The closing compare's apply is a put-back of its own: a change that landed during the
    // first apply counts again for the loop guard (#1595). After a failed first apply it retries
    // the same put-back, which counts once.
    const putBack = rerun ? [p.ops] : failed ? [[...p.ops, ...again.ops]] : [p.ops, again.ops];
    if (!rerun) {
      // A warning of the first plan alone says why an edit of the file changed nothing: the
      // closing compare, whose base has that edit, has no reason to repeat it.
      const said = new Set(again.metaWarnings.map((w) => `${w.line}\0${w.message}`));
      const metaWarnings = [
        ...again.metaWarnings,
        ...p.metaWarnings.filter((w) => !said.has(`${w.line}\0${w.message}`)),
      ];
      p = {
        ...again,
        removed: [...p.removed, ...again.removed],
        skipped: p.skipped,
        metaWarnings,
      };
    }
    if (!live()) return;
    this.paused = null;
    const saved: Base | null =
      rerun && failed
        ? await this.withoutGivenBack(applying, metaDone.removed)
        : rerun
          ? next
          : this.withWithheld(
              { ...next, tables: again.base.tables },
              { ...again.base, fileKeywords: fileKeywordsAgain },
            );
    let holdSaid: string | null = null;
    if (outside && !outside.putBack) {
      holdSaid = this.guardItems(outside.merge.putBack, r.warnings, content);
    } else if (how.trigger === "places" && !outside) {
      holdSaid = this.guard(
        putBack,
        base,
        saved as Base,
        r.warnings,
        content,
        eventTables,
        metaDone.rounds,
      );
    }
    this.metaWarnings = await this.keywordWarnings(file, r.tables, p, metaDone.taken);
    this.keywordWaits = p.metaWarnings.length > 0 || metaDone.taken.length > 0;
    this.report([], r.warnings);
    // With no table left, a base that withholds anything stays for the next table (Behaviour 16).
    // So does one that lists what a private window made (Behaviour 12).
    const gone = source === null && !saved?.tables.length;
    await this.saveBase(gone && saved ? restOf(saved, saved.source) : saved);
    if (!live()) return;
    // What a private window touched is now in the base's `local` list, or put back.
    // A guid an event touched during this run is left for the next one, which reads it again,
    // and so is every one when the apply failed and the run after it is to make the put-backs.
    // So is one in a table that the loop guard has paused: no run reads that table's folder
    // until the pause ends, and the run that does must still know the mark. While a table is
    // paused, only a mark of a bookmark of another table, or of one now listed as local, goes.
    // An item that the plan left as it is for a keyword keeps its mark too: Places may still
    // hold what the private window gave it, which no later merge, takeover, `:bookmarks
    // forget` or export may write to the file, until a run puts it back. So does one Places has
    // outside every table's folder, which no run changes (core's marksOutside).
    const undone = rerun && failed;
    const held = new Set(p.held);
    if (lastRead) {
      const outsideMarks = marksOutside({
        places: lastRead,
        folders: (saved?.tables ?? []).map((t) => t.folder),
        marked: [...marks.added, ...marks.changed],
      });
      for (const g of outsideMarks) held.add(g);
    }
    // A mark the last run kept for a held item, with no event since, is no new change to say.
    const touchedPrivately = privateSeen.some((g) => !this.heldMarks.has(g) || marks.seen.has(g));
    const listed = new Set(saved?.local);
    const waits = (g: string) => {
      if (!this.held.size) return false;
      const table = this.tableOf.get(g);
      return table === undefined ? !listed.has(g) : this.held.has(table);
    };
    let unmarked = false;
    for (const g of undone ? [] : privateSeen) {
      if ((marks.seen.get(g) ?? 0) > seenBefore || waits(g)) continue;
      if (!held.has(g)) {
        unmarked = marks.added.delete(g) || unmarked;
        unmarked = marks.changed.delete(g) || unmarked;
      }
      marks.normal.delete(g);
      marks.seen.delete(g);
    }
    if (!undone) {
      this.heldMarks = new Set([...held].filter((g) => marks.added.has(g) || marks.changed.has(g)));
    }
    // The run applied its plan: the private marks it read are in the base's `withheld` now.
    for (const g of undone ? [] : privateMetaSeen) {
      if ((marks.meta.get(g) ?? 0) > seenBefore) continue;
      unmarked = marks.meta.delete(g) || unmarked;
    }
    if (unmarked) await this.savePrivate();
    // Behaviour 15 under "all": the keywords and tags Places holds for the URL-string lines of
    // a table's first run go into the file as one edit, as inline tables. What a private window
    // gave is not among them (placesState): the line of such a bookmark stays a URL string. Not
    // on a new Places database's first run, which writes nothing back (D17). A line whose
    // keyword or tags changed in Firefox during the apply is left to the next run's merge, which
    // writes what Places holds now rather than what this run read.
    if (!live()) return;
    let metaAdopted: string | null = null;
    const changedSince = new Set<string>();
    for (const o of again.outsideMeta) {
      const url = urlAtLine(tables, o.table, o.line);
      if (url) changedSince.add(url);
    }
    const toAdopt = adoptMeta
      .map((a) => ({ ...a, items: a.items.filter((i) => !changedSince.has(i.url)) }))
      .filter((a) => a.items.length);
    if (toAdopt.length && this.writeBack === "all" && source && !undone && !fresh) {
      metaAdopted = await this.adoptMetaLines(source, toAdopt);
      if (!live()) return;
    }
    for (const link of p.links) this.link(link.name, link.folder);
    const loaded = this.lastInput !== input;
    this.lastInput = input;
    const named = metaDone.set.filter(
      (o) => !fileHad.has(`${o.url}\0${o.op === "setKeyword" ? o.keyword : ""}`),
    );
    const adoptedSaid = [how.adopted, metaAdopted].filter((x) => !!x).join("; ");
    this.notices(
      { ...how, ...(adoptedSaid ? { adopted: adoptedSaid } : {}) },
      p,
      loaded,
      bookmarklets,
      burst,
      touched,
      holdSaid,
      outside,
      touchedPrivately,
      { named, rounds: metaDone.rounds },
      source ?? BOOKMARKS_FILE,
    );
    if (rerun) this.enqueue({ trigger: "places", retried: failed });
    // The lines just written are read as the file's own, now rather than at the next poll.
    // As Vimma's own edit, which neither counts as the user's answer to a pause nor says what it
    // removed.
    else if (metaAdopted) this.enqueue({ trigger: "vimma" });
  }

  /**
   * Behaviour 13 (`write_back = "all"`): merges Places' outside changes with the file and the base
   * (core's mergeOutside) and writes them to the file in the edit queue (D11), computed again from
   * the file's text when it is written, once more if it changed meanwhile. A removal of many asks
   * first (D14): `y` writes it; `n` or no answer puts the removals back and writes the rest. A
   * merge or a write that fails
   * writes nothing and pauses until the file changes, so Places keeps the change: never lost.
   * Returns null when the run stops here (it asked, or paused); `putBack`: the run writes nothing
   * and puts Places back (the first run on a new Places database, D17). `read` is Places as the
   * merge read it, and `putBackGuids` the bookmarks it withheld for, which the plan takes too.
   * Places' keywords and tags go to the merge, which writes an outside change of them as it does
   * a title's (docs/specs/bookmarks-tags-keywords.md, Behaviour 13), but for what a private
   * window gave (Behaviour 16).
   * @param text  the bookmarks file's text as the run read it
   */
  async writeOutside(
    source: BookmarksSource,
    base: Base,
    how: RunHow,
    input: string,
    burst: Map<string, Set<string>>,
    text: string,
    marks: Marks = {
      added: this.privateAdded,
      changed: this.privateChanged,
      normal: this.publicChanged,
      meta: this.privateMeta,
      seen: this.windowSeen,
    },
    live: () => boolean = () => true,
  ) {
    const read = await this.readPlaces(true);
    if (!live()) return null;
    const tree = read.tree;
    const putBackGuids = new Set([...marks.changed, ...marks.meta.keys()]);
    const options: Omit<Parameters<typeof mergeOutside>[0], "text"> = {
      source,
      base,
      places: tree,
      bookmarklets: this.bookmarklets,
      hold: this.held,
      local: new Set([...(base.local ?? []), ...marks.added].filter((g) => !marks.normal.has(g))),
      putBackGuids,
      keepRemovals: !!how.keepRemovals,
      ...(read.meta ? { meta: read.meta } : {}),
    };
    const first = mergeOutside({ ...options, text });
    if (!first.ok) {
      this.failOutside(source, first.error, input, base);
      return null;
    }
    // Behaviour 16: what the merge withholds is kept, also when the run stops here.
    const keepWithheld = async () => {
      await this.saveBase(this.withWithheld({ ...base }, first.base));
    };
    const putBack = how.trigger === "start" && this.freshDatabase;
    if (putBack) {
      return { merge: first, base, written: null, putBack: true, read, putBackGuids };
    }
    const removing = first.removing.reduce((n, x) => n + x.count, 0);
    const many = tooManyRemoved(first.removing.map((x) => ({ removed: x.count, had: x.had })));
    if (many && !(how.outside !== undefined && removing <= how.outside)) {
      const who = whoChanged(
        burst,
        first.removing.map((x) => x.table),
      );
      const from = first.removing.map((x) => JSON.stringify(x.table)).join(", ");
      await keepWithheld();
      this.paused = { why: "declined", input };
      this.follow(base);
      this.askYesNo(
        `${who} removes ${plural(removing, "bookmark")} from ${from}: remove them from ${source}? y/N`,
        () => {
          this.paused = null;
          this.enqueue({ trigger: "places", outside: removing });
        },
        () => {
          this.paused = null;
          // Only the removals are put back: what the same batch added, renamed or moved is
          // still written, so declining (or not answering) never deletes it everywhere.
          this.say(
            `${source}: ${who}'s removal of ${plural(removing, "bookmark")} put back from the file; the rest of the change is written`,
          );
          this.enqueue({ trigger: "places", keepRemovals: true });
        },
      );
      return null;
    }
    const merged: Base = this.withWithheld(
      {
        version: 1,
        source,
        tables: first.base.tables,
        ...(first.local.length ? { local: first.local } : {}),
      },
      first.base,
    );
    if (first.text === null) {
      return { merge: first, base: merged, written: null, putBack: false, read, putBackGuids };
    }
    let merge = first;
    const allowed = how.outside ?? (many ? 0 : removing);
    const compute = (now: string | null) => {
      if (!live()) return { error: STOPPED };
      if (now === null) return { error: `${source} is missing; Firefox's change kept` };
      const m = now === text ? first : mergeOutside({ ...options, text: now });
      if (!m.ok) return { error: m.error };
      const n = m.removing.reduce((k, x) => k + x.count, 0);
      if (
        n > allowed &&
        tooManyRemoved(m.removing.map((x) => ({ removed: x.count, had: x.had })))
      ) {
        return { error: `${source} changed meanwhile; Firefox's change kept` };
      }
      merge = m;
      return { text: m.text };
    };
    const path = source === BOOKMARKS_FILE ? this.path : this.configPath();
    for (let attempt = 0; ; attempt++) {
      const w = this.writeFile
        ? await this.writeFile(path, compute)
        : { error: `${source} cannot be written now` };
      if ("error" in w) {
        // D11: a file changed while it was edited is edited again once from its new text.
        if ("changed" in w && w.changed && attempt === 0) continue;
        if (!live()) return null;
        await keepWithheld();
        this.failOutside(source, w.error, input, base);
        return null;
      }
      if (w.text !== null && source === "config.toml") {
        this.configText = w.text;
        this.reloadConfig();
      }
      const after: Base = this.withWithheld(
        {
          version: 1,
          source,
          tables: merge.base.tables,
          ...(merge.local.length ? { local: merge.local } : {}),
        },
        merge.base,
      );
      // Saved at once, so the base and the file agree even if Firefox stops before the run ends.
      // (Also after a stop that came while the file was written: the file has the merge.)
      await this.saveBase(after);
      return { merge, base: after, written: w.text, putBack: false, read, putBackGuids };
    }
  }

  /**
   * `base` with the `withheld` and the `fileKeywords` of `from`, a base a plan or a merge
   * returned (Behaviour 16, Design decision 5): with the feature off those are the stored base's
   * own, carried as they are.
   */
  withWithheld(
    base: Base,
    from: { withheld?: Base["withheld"]; fileKeywords?: Base["fileKeywords"] },
  ): Base {
    const rest = { ...base };
    delete rest.withheld;
    delete rest.fileKeywords;
    return {
      ...rest,
      ...(from.withheld ? { withheld: from.withheld } : {}),
      ...(from.fileKeywords?.length ? { fileKeywords: from.fileKeywords } : {}),
    };
  }

  /**
   * Outside changes that cannot be written (the merge refused, the file could not be written):
   * nothing is put back, so Places keeps them; both ways pause until the file changes.
   */
  failOutside(source: BookmarksSource, error: string, input: string, base: Base) {
    console.error(`vimma: Firefox's bookmark change not written: ${error}`);
    if (this.paused?.why !== "failed") {
      this.say(
        `${source}: Firefox's change could not be written (${error}); kept in Firefox, paused until the file changes`,
      );
    }
    this.paused = { why: "failed", input };
    this.follow(base);
  }

  /** Whether Vimma's keys write the file now (`write_back = "all"` or "vimma", a writer). */
  writable() {
    return (this.writeBack === "all" || this.writeBack === "vimma") && !!this.writeFile;
  }

  /**
   * D7: writes what taken-over folders hold that their tables lack to the end of each table.
   * Returns what to say, or null when nothing was written.
   */
  async adopt(
    source: BookmarksSource,
    adopt: { table: string; items: { names: string[]; url: string | null; from?: string }[] }[],
  ) {
    const w = await this.writeEdits(
      source,
      adopt.map((a) => ({ op: "append", table: a.table, items: a.items })),
    );
    if ("error" in w) {
      console.warn(`vimma: bookmarks not taken into ${source}: ${w.error}`);
      return null;
    }
    const said = w.results
      .map((r, i) => ({ n: r.written, table: (adopt[i] as { table: string }).table }))
      .filter((x) => x.n)
      .map((x) => `${plural(x.n, "bookmark")} of ${JSON.stringify(x.table)} written to ${source}`);
    // Behaviour 15: a second item of one name is written, and renamed in Places, as `name (2)`.
    const renamed = adopt
      .flatMap((a) => a.items)
      .filter((i) => i.from !== undefined)
      .map((i) => `${JSON.stringify(i.from)} as ${JSON.stringify(i.names.at(-1))}`);
    if (renamed.length) said.push(`a name a folder holds twice is written ${renamed.join(", ")}`);
    return said.length ? `${BOOKMARKS_FILE}: ${said.join(", ")}` : null;
  }

  /**
   * docs/specs/bookmarks-tags-keywords.md Behaviour 15: writes the keywords and tags a table's
   * first run found in Places to its URL-string lines, as inline tables, in one edit. A line
   * that changed since (another URL, or an inline table of the user's) is left as it is.
   * Returns what to say, or null when nothing was written.
   */
  async adoptMetaLines(source: BookmarksSource, adopt: MirrorPlan["adoptMeta"]) {
    const w = await this.writeEdits(
      source,
      adopt.map((a) => ({ op: "setMeta", table: a.table, items: a.items })),
    );
    if ("error" in w) {
      console.warn(`vimma: keywords and tags not taken into ${source}: ${w.error}`);
      return null;
    }
    const said = w.results
      .map((r, i) => ({ n: r.written, table: (adopt[i] as { table: string }).table }))
      .filter((x) => x.n)
      .map(
        (x) =>
          `keywords and tags of ${plural(x.n, "bookmark")} of ${JSON.stringify(x.table)} written to ${source}`,
      );
    return said.length ? `${BOOKMARKS_FILE}: ${said.join(", ")}` : null;
  }

  /**
   * The put-back loop guard (open question 2, answer b): notes each bookmark a burst's run put
   * back; a table where one was put back three times in ten minutes pauses both ways, with a
   * notice and a line in the status bar, until the file changes.
   * @param rounds  what each of the run's applies did
   * @param before  the base the run started from
   * @param after  the base it saved
   * @param content  the bookmarks' hash now: the pause lasts until it changes
   * @param eventTables  the table of each guid the burst named
   * @param metaRounds  the keyword and tag writes of each apply, by URL
   * @returns what to say
   */
  guard(
    rounds: readonly (readonly MirrorOp[])[],
    before: Base | null,
    after: Base,
    warnings: BookmarksFileError[],
    content: string,
    eventTables: ReadonlyMap<string, string>,
    metaRounds: readonly (readonly MetaOp[])[] = [],
  ): string | null {
    const items: { table: string; id: string; round: number }[] = [];
    for (const [round, ops] of rounds.entries()) {
      for (const o of ops) {
        const guid = o.op === "reorder" ? o.parentGuid : o.guid;
        const at = locateInBase(after, guid) ?? locateInBase(before, guid);
        const table = at?.table ?? eventTables.get(guid);
        if (!table) continue;
        // A line of the file by its path; an item only Places had, by its guid (Sync keeps it).
        const id = at
          ? `${o.op === "reorder" ? "order" : at.kind}\0${at.path.join("\0")}`
          : `guid\0${guid}`;
        items.push({ table, id, round });
      }
    }
    for (const [round, ops] of metaRounds.entries()) {
      for (const o of ops) items.push({ table: o.table, id: `meta\0${o.url}`, round });
    }
    return this.guardItems(items, warnings, content);
  }

  /**
   * The loop guard's count of the bookmarks one run put back (open question 2): under
   * `write_back = "all"` those where the file won over Places' change, by guid (Sync keeps it).
   * @param content  the bookmarks' hash now: the pause lasts until it changes
   * @returns what to say
   */
  guardItems(
    items: readonly { table: string; id: string; round?: number }[],
    warnings: BookmarksFileError[],
    content: string,
  ): string | null {
    if (!items.length) return null;
    const tripped = notePutBacks(this.putBacks, items, Date.now()).filter((t) => !this.held.has(t));
    if (!tripped.length) return null;
    for (const t of tripped) this.held.add(t);
    this.heldContent = content;
    this.report([], warnings);
    return `${BOOKMARKS_FILE}: ${tripped.map((t) => JSON.stringify(t)).join(", ")} put back ${PUT_BACK_TIMES} times in ${
      PUT_BACK_WINDOW_MS / 60_000
    } minutes; paused both ways until the file changes`;
  }

  /**
   * Writes edits of the bookmarks file in turn, inside the edit queue (D11), through a temporary
   * file renamed over it; computed again once from the new text when the file changed meanwhile.
   * After an edit of config.toml's inline tables, config.toml is read again (outside the queue).
   * @returns `before` and `after`: the text read and the text written (null: nothing written)
   */
  async writeEdits(
    source: BookmarksSource,
    changes: readonly BookmarkChange[],
  ): Promise<
    | {
        results: Extract<ReturnType<typeof editBookmarks>, { ok: true }>[];
        written: boolean;
        before: string | null;
        after: string | null;
      }
    | { error: string }
  > {
    if (!this.writeFile) return { error: NONE_REFUSAL };
    const path = source === BOOKMARKS_FILE ? this.path : this.configPath();
    let results: Extract<ReturnType<typeof editBookmarks>, { ok: true }>[] = [];
    const compute = (text: string | null) => {
      results = [];
      if (text === null) return { error: `${source} is missing; nothing written` };
      let out = text;
      for (const c of changes) {
        const r = editBookmarks(out, source, c, {
          bookmarklets: this.bookmarklets,
          meta: true,
        });
        if (!r.ok) return { error: r.error };
        results.push(r);
        out = r.text;
      }
      return { text: out === text ? null : out };
    };
    let read: string | null = null;
    const reading = (text: string | null) => {
      read = text;
      return compute(text);
    };
    for (let attempt = 0; ; attempt++) {
      const w = await this.writeFile(path, reading);
      if (!("error" in w)) {
        if (w.text !== null && source === "config.toml") {
          this.configText = w.text;
          this.reloadConfig();
        }
        return { results, written: w.text !== null, before: read, after: w.text };
      }
      // D11: a file changed while it was edited is edited again once from its new text.
      if (!w.changed || attempt > 0) return { error: w.error };
    }
  }

  /**
   * Puts back the text an edit replaced, while the file still holds what the edit wrote.
   * @returns whether the file holds its old text again
   */
  async revert(
    source: BookmarksSource,
    w: { before: string | null; after: string | null },
  ): Promise<boolean> {
    const { before, after } = w;
    if (!this.writeFile || before === null) return false;
    if (after === null) return true; // nothing was written
    let ok = false;
    const path = source === BOOKMARKS_FILE ? this.path : this.configPath();
    const r = await this.writeFile(path, (text) =>
      text === after ? { text: before } : { error: `${path} changed meanwhile; not put back` },
    );
    if ("error" in r) console.error(`vimma: ${r.error}`);
    else {
      ok = true;
      if (source === "config.toml") {
        this.configText = before;
        this.reloadConfig();
      }
    }
    return ok;
  }

  /**
   * One of Vimma's bookmark changes in a mirrored folder (Behaviour 10, D18), in the edit queue:
   * the file is edited first, the base follows (so every moved item keeps its guid), Places is
   * changed where the change leaves or enters the mirrored folders, and a run brings Places to
   * the file. Nothing reaches Places when the file is not written.
   */
  edit(change: FileChange): Promise<FileChangeResult> {
    if (!this.active) return Promise.resolve({ error: MIRRORED_REFUSAL });
    return this.edits
      .run(() => this.editNow(change))
      .catch((e) => {
        console.error("vimma: bookmarks.toml not written", e);
        return { error: `${BOOKMARKS_FILE} not written: ${e?.message ?? e}` };
      });
  }

  /**
   * edit(), in the queue.
   */
  async editNow(change: FileChange): Promise<FileChangeResult> {
    if (!this.ready || this.base === undefined) {
      return { error: `${BOOKMARKS_FILE} is still loading; try again` };
    }
    // Outside changes waiting for their burst are put back first, so the base is what Places
    // holds when the change is read against it.
    if (this.burstTimer !== null || this.burst.size) {
      if (this.burstTimer !== null) lazy.clearTimeout(this.burstTimer);
      this.burstTimer = null;
      await this.run({ trigger: "places" });
    }
    if (this.paused || !this.writable()) return { error: this.refusal() };
    const base = this.base;
    const { text: fileText, problem } = await this.readFile();
    const read = problem
      ? null
      : readBookmarks({ file: fileText, config: this.configText ?? null, meta: true });
    if (!base || !read || read.errors.length || !read.from) {
      return { error: `${BOOKMARKS_FILE} cannot be read now; nothing written` };
    }
    const source = read.from;
    const PU = places();
    const B = PU.bookmarks;
    const at = (g: string) => locateInBase(base, g);
    const notYet = `${BOOKMARKS_FILE} does not hold that yet; try again in a moment`;
    const held = (t: string | undefined) =>
      t !== undefined && this.held.has(t)
        ? `${BOOKMARKS_FILE}: ${JSON.stringify(t)} is paused (put back ${PUT_BACK_TIMES} times); edit the file to go on`
        : null;
    let changes: BookmarkChange[] = [];
    let baseEdit: (
      results: Extract<ReturnType<typeof editBookmarks>, { ok: true }>[],
    ) => Parameters<typeof baseAfterEdit>[1] = () => ({});
    let placesOp: (() => Promise<void>) | null = null;
    /**
     * A move out of the file whose Places step never ran: writes the item back into the file
     * where it was (#1347), so it is never in neither the file nor the base.
     */
    let restore: (() => Promise<boolean>) | null = null;
    // Whether the Places step changed anything yet: a revert must never lose an item, so the
    // file and the base go back only while Places is as it was.
    let placesChanged = false;
    const step = async <T,>(write: Promise<T>): Promise<T> => {
      const done = await write;
      placesChanged = true;
      return done;
    };
    let count = 0;

    switch (change.type) {
      case "add": {
        const loc = at(change.parent);
        if (!loc || loc.kind === "bookmark") return { error: notYet };
        const h = held(loc.table);
        if (h) return { error: h };
        changes = [
          {
            op: "add",
            table: loc.table,
            folders: [...loc.path, ...change.missing],
            title: change.title,
            url: change.url,
          },
        ];
        break;
      }
      case "move": {
        const src = at(change.guid);
        const dst = at(change.parent);
        if (src?.kind === "table" || dst?.kind === "bookmark") {
          return { error: "a workspace's mirrored folder is renamed with :wsrename" };
        }
        const h = held(src?.table) ?? held(dst?.table);
        if (h) return { error: h };
        const guid = change.guid;
        if (src && dst) {
          changes = [
            {
              op: "move",
              table: src.table,
              kind: src.kind,
              path: src.path,
              toTable: dst.table,
              toFolders: [...dst.path, ...change.missing],
              toTitle: change.title ?? (src.path.at(-1) as string),
            },
          ];
          baseEdit = (res) => ({ moves: res[0]?.moves ?? [] });
        } else if (src) {
          // Out of the file into a folder it does not mirror.
          changes = [{ op: "remove", table: src.table, kind: src.kind, path: src.path }];
          baseEdit = () => ({ drop: [{ table: src.table, kind: src.kind, path: src.path }] });
          placesOp = async () => {
            const parentGuid = await change.outside();
            const info: { guid: string; parentGuid: string; index: number; title?: string } = {
              guid,
              parentGuid,
              index: B.DEFAULT_INDEX,
            };
            if (change.title !== null) info.title = change.title;
            this.expectWrite(guid, { parentGuid, title: info.title });
            await step(B.update(info));
          };
          restore = async () => {
            const tree = await PU.promiseBookmarksTree(guid);
            const node = tree ? treeNode(tree as PlacesNode) : null;
            if (!node || !this.base) return false;
            node.title = src.path.at(-1) as string;
            const back = await this.writeEdits(source, [
              { op: "addTree", table: src.table, folders: src.path.slice(0, -1), node },
            ]);
            if ("error" in back) return false;
            const entries = back.results[0]?.entries ?? [];
            await this.saveBase(baseAfterEdit(this.base, { add: [{ table: src.table, entries }] }));
            return true;
          };
        } else if (dst) {
          // Into the file from a folder it does not mirror: the item and everything in it.
          const tree = await PU.promiseBookmarksTree(guid);
          if (!tree) return { error: "bookmark: it is gone" };
          const node = treeNode(tree as PlacesNode);
          if (!node) return { error: "bookmark: a separator is not a bookmark" };
          if (change.title !== null) node.title = change.title;
          changes = [
            {
              op: "addTree",
              table: dst.table,
              folders: [...dst.path, ...change.missing],
              node,
            },
          ];
          baseEdit = (res) => ({ add: [{ table: dst.table, entries: res[0]?.entries ?? [] }] });
          placesOp = async () => {
            this.expectWrite(guid, { parentGuid: change.parent });
            await step(B.update({ guid, parentGuid: change.parent, index: B.DEFAULT_INDEX }));
          };
        } else return { error: notYet };
        break;
      }
      case "remove": {
        const src = at(change.guid);
        if (!src) return { error: notYet };
        if (src.kind === "table") {
          return {
            error: `a workspace's mirrored folder goes with :wsdelete, or with its table in ${source}`,
          };
        }
        const h = held(src.table);
        if (h) return { error: h };
        changes = [{ op: "remove", table: src.table, kind: src.kind, path: src.path }];
        baseEdit = () => ({ drop: [{ table: src.table, kind: src.kind, path: src.path }] });
        placesOp = async () => {
          await step(B.remove(change.guid));
        };
        break;
      }
      case "renameTable": {
        const loc = at(change.folder);
        if (loc?.kind !== "table") return { error: notYet };
        const h = held(loc.table);
        if (h) return { error: h };
        if (loc.table === change.to) return { guid: change.folder, path: [], count: 0 };
        changes = [{ op: "renameTable", from: loc.table, to: change.to }];
        baseEdit = () => ({ renameTable: { from: loc.table, to: change.to } });
        break;
      }
      case "removeTable": {
        const loc = at(change.folder);
        if (loc?.kind !== "table") return { error: notYet };
        const h = held(loc.table);
        if (h) return { error: h };
        changes = [{ op: "removeTable", name: loc.table }];
        baseEdit = () => ({ removeTable: loc.table });
        placesOp = async () => {
          await step(B.remove(change.folder));
        };
        break;
      }
      case "moveTable": {
        const from = at(change.from);
        // Refused before anything is made: into() may make the workspace's folder in Places.
        const before =
          held(from?.table) ?? held(change.target ? at(change.target)?.table : undefined);
        if (before) return { error: before };
        if (from?.kind !== "table" && !(change.target && at(change.target)?.kind === "table")) {
          return { error: notYet };
        }
        const into = await change.into();
        const to = at(into);
        const tree = (await PU.promiseBookmarksTree(change.from)) as PlacesNode | null;
        const kids = tree?.children ?? [];
        count = kids.length;
        if (from?.kind === "table" && to?.kind === "table") {
          changes = [{ op: "mergeTable", from: from.table, to: to.table }];
          baseEdit = (res) => ({ moves: res[0]?.moves ?? [], removeTable: from.table });
        } else if (from?.kind === "table") {
          changes = [{ op: "removeTable", name: from.table }];
          baseEdit = () => ({ removeTable: from.table });
        } else if (to?.kind === "table") {
          // One edit for every item, so the file is read and checked once (not once per item).
          const nodes: TreeNode[] = [];
          for (const k of kids) {
            const node = treeNode(k);
            if (node) nodes.push(node);
          }
          changes = [{ op: "addTrees", table: to.table, folders: [], nodes }];
          baseEdit = (res) => ({ add: [{ table: to.table, entries: res[0]?.entries ?? [] }] });
        } else return { error: notYet };
        const h = held(from?.table) ?? held(to?.table);
        if (h) return { error: h };
        placesOp = async () => {
          for (const k of kids) {
            this.expectWrite(k.guid as string, { parentGuid: into });
            await step(
              B.update({
                guid: k.guid as string,
                parentGuid: into,
                index: B.DEFAULT_INDEX,
              }),
            );
          }
          const left = (await PU.promiseBookmarksTree(change.from))?.children ?? [];
          if (!left.length) await step(B.remove(change.from));
        };
        break;
      }
    }

    const w = await this.writeEdits(source, changes);
    if ("error" in w) return w;
    const results = w.results;
    await this.saveBase(baseAfterEdit(base, baseEdit(results)));
    if (placesOp) {
      let failed: unknown = null;
      this.applying = true;
      try {
        await placesOp();
      } catch (e) {
        failed = e ?? "failed";
      } finally {
        this.applying = false;
        this.applyingWrites.clear();
        this.burst.clear();
      }
      if (failed) {
        // D18: a revert never loses an item. While Places is as it was, the file and the base go
        // back to what they held; once part of the change is in Places (a :wsdelete m that
        // moved some items), the edit stays and the run brings Places to the file, so an item
        // that did not move gets a copy from the file: at worst twice, never nowhere. A revert
        // the file refuses (changed meanwhile) keeps the edited base, which matches the file.
        console.error("vimma: bookmark change failed in Places", failed);
        const why = (failed as Thrown)?.message ?? String(failed);
        if (!placesChanged && (await this.revert(source, w))) {
          await this.saveBase(base);
          await this.run({ trigger: "vimma" });
          return { error: `bookmark: not changed (${why}); ${BOOKMARKS_FILE} is as it was` };
        }
        // #1347: the file changed meanwhile, so the line could not go back by a revert. A move out
        // whose bookmark is still in the mirrored folder is written back into the file; failing
        // that, it moves to Other Bookmarks, where no run removes it.
        if (!placesChanged && restore) {
          const back = await restore().catch((e) => {
            console.error("vimma: bookmark not written back", e);
            return false;
          });
          if (!back && change.type === "move") {
            await B.update({
              guid: change.guid,
              parentGuid: PLACES_ROOTS.unfiled,
              index: B.DEFAULT_INDEX,
            }).catch((e: unknown) =>
              console.error("vimma: bookmark not moved to Other Bookmarks", e),
            );
          }
          await this.run({ trigger: "vimma" });
          return {
            error: back
              ? `bookmark: not moved (${why}); ${BOOKMARKS_FILE} holds it again`
              : `bookmark: not moved (${why}); it is in Other Bookmarks`,
          };
        }
        await this.run({ trigger: "vimma" });
        return {
          error: `bookmark: only partly changed in Firefox (${why}); ${BOOKMARKS_FILE} has the change, and Firefox follows it`,
        };
      }
    }
    await this.run({ trigger: "vimma" });
    const last = results.at(-1);
    const path = last?.path ?? [];
    let guid: string | null = null;
    if (change.type === "move") guid = change.guid;
    else if (change.type === "add" && change.url !== null && last) {
      const table = (changes[0] as { table: string }).table;
      guid =
        this.base?.tables
          .find((t) => t.name === table)
          ?.entries.find((e) => e.kind === "bookmark" && e.path.join("\0") === path.join("\0"))
          ?.guid ?? null;
    }
    const renamed = results.find((r) => r.renamed)?.renamed;
    return { guid, path, count, ...(renamed ? { renamed } : {}) };
  }

  /**
   * What the run says (Behaviour 5, 6, 14), as one notice. A put-back is said only for a table
   * the run changed: a separator or a kept bookmarklet is no change to put back.
   * @param loaded  the file or its settings changed since the last run
   * @param burst  who changed each table before the run
   * @param touched  the tables the run changed
   * @param holdSaid  what the loop guard says, after the rest
   * @param outside  what the run wrote
   *   of Places' outside changes (`write_back = "all"`)
   * @param privateTouched  a private window changed a mirrored folder (Behaviour 12)
   * @param metaDone  the keywords set to name (Behaviour 8), and the keyword and tag writes the
   *   run applied
   * @param file  the bookmarks file the run read
   */
  notices(
    how: RunHow,
    p: ReturnType<typeof planMirror>,
    loaded: boolean,
    bookmarklets: string,
    burst: Map<string, Set<string>>,
    touched: ReadonlySet<string>,
    holdSaid: string | null = null,
    outside?: Awaited<ReturnType<BookmarksFileImpl["writeOutside"]>>,
    privateTouched?: boolean,
    metaDone?: { named: readonly MetaOp[]; rounds: readonly (readonly MetaOp[])[] },
    file: string = BOOKMARKS_FILE,
  ) {
    const said: string[] = how.adopted ? [how.adopted] : [];
    const fromFile: Map<string, number> = new Map();
    for (const r of p.removed) {
      if (r.cause === "file" || r.cause === "adopt") {
        fromFile.set(r.table, (fromFile.get(r.table) ?? 0) + r.count);
      }
    }
    // Vimma's own edit says what it did itself.
    if (how.trigger === "vimma") fromFile.clear();
    for (const [table, n] of fromFile) {
      said.push(
        `${BOOKMARKS_FILE}: ${plural(n, "bookmark")} removed from ${JSON.stringify(table)}`,
      );
    }
    if (outside && !outside.putBack) said.push(...this.outsideNotices(outside, burst));
    if (privateTouched && this.writeBack === "all") {
      said.push(`${BOOKMARKS_FILE}: a change made from a private window is not written`);
    }
    if (how.trigger === "places" && (!outside || outside.putBack)) {
      for (const [table, who] of burst) {
        if (!touched.has(table)) continue;
        said.push(
          `${BOOKMARKS_FILE}: ${[...who].join(", ")} change to ${JSON.stringify(table)} put back (write_back = "${this.writeBack}")`,
        );
      }
    }
    // Under "all", what a run still puts back of keywords and tags is a private window's
    // change to a table line (Behaviour 16) or one the file won (Design decision 1).
    if (how.trigger === "places" && outside && !outside.putBack && metaDone) {
      const tables = new Set(metaDone.rounds.flatMap((ops) => ops.map((o) => o.table)));
      for (const [table, who] of burst) {
        if (!tables.has(table)) continue;
        said.push(
          `${file}: ${[...who].join(", ")} change to the keywords and tags of ${JSON.stringify(table)} put back from the file`,
        );
      }
    }
    // Behaviour 8: each keyword a run sets, and where it leads; putting back one the base records
    // as the file's (a Library change undone) names nothing.
    if (metaDone?.named.length) said.push(keywordsNotice(metaDone.named, file));
    if (loaded && p.skipped.length && how.trigger !== "vimma") {
      const [first] = p.skipped;
      const more = p.skipped.length > 1 ? ` (and ${p.skipped.length - 1} more)` : "";
      said.push(
        `${BOOKMARKS_FILE}:${first?.line}: bookmarklet not added (bookmarklets = "${bookmarklets}")${more}`,
      );
    }
    if (holdSaid) said.push(holdSaid);
    if (said.length) this.say(said.join("; "));
  }

  /**
   * What writing Places' outside changes says (Behaviour 13, 15): conflicts the file won,
   * removals written, names made unique, and items the file cannot hold, each once.
   */
  outsideNotices(
    outside: NonNullable<Awaited<ReturnType<BookmarksFileImpl["writeOutside"]>>>,
    burst: Map<string, Set<string>>,
  ): string[] {
    const m = outside.merge;
    const said: string[] = [];
    for (const c of m.conflicts) {
      const where = [JSON.stringify(c.table), ...c.path].join("/");
      said.push(
        `${BOOKMARKS_FILE} kept ${where}; ${whoChanged(burst, [c.table])}'s ${c.what} put back`,
      );
    }
    if (outside.written !== null) {
      for (const x of m.removing) {
        said.push(
          `${BOOKMARKS_FILE}: ${whoChanged(burst, [x.table])} removed ${plural(x.count, "bookmark")} from ${JSON.stringify(x.table)}`,
        );
      }
      for (const x of m.renamed) {
        said.push(
          `${BOOKMARKS_FILE}: ${JSON.stringify(x.from)} written as ${JSON.stringify(x.to)} in ${JSON.stringify(x.table)}`,
        );
      }
    }
    const local = new Set(m.local);
    // Named once each; an item that left `keep` is forgotten, so the set stays as small as it.
    const keep = new Set(m.keep);
    for (const g of this.keptSaid) if (!keep.has(g)) this.keptSaid.delete(g);
    const fresh = m.keep.filter((g) => !local.has(g) && !this.keptSaid.has(g));
    for (const g of fresh) this.keptSaid.add(g);
    if (fresh.length) {
      said.push(
        `${BOOKMARKS_FILE}: ${plural(fresh.length, "bookmark")} the file cannot hold ${
          fresh.length === 1 ? "stays" : "stay"
        } in Firefox only`,
      );
    }
    return said;
  }

  /**
   * Behaviour 7 and 18: asked outside the run (D11), in the most recent window, once its prompt
   * line and command line are free (never over a prompt the user is typing in); the 60 s start
   * when it shows. A `y` runs the plan again, approving `removing` removals and no more. `n`,
   * Esc, a closed prompt or no answer in time applies nothing and pauses until the file changes.
   */
  question(text: string, removing: number, input: string) {
    this.askYesNo(
      text,
      () => {
        this.paused = null;
        this.enqueue({ trigger: "file", approved: removing, asked: input });
      },
      () => this.say(`${BOOKMARKS_FILE} not applied; bookmarks paused until the file changes`),
      true,
    );
  }

  /**
   * A y/N question outside the run (D11), in the most recent window once it is free. `no` runs
   * on `n`, Esc, a closed prompt or no answer in time; a newer question, `:bookmarks forget` or
   * the mirror stopping cancel it, which is a `no` only when `cancelIsNo`.
   */
  askYesNo(text: string, yes: () => void, no: () => void, cancelIsNo: boolean = false) {
    this.cancelAsk?.();
    let answered = false;
    let timer: number | null = null;
    let close: (() => void) | null = null;
    const end = () => {
      answered = true;
      if (timer !== null) lazy.clearTimeout(timer);
      this.cancelAsk = null;
    };
    const onNo = () => {
      if (answered) return;
      end();
      no();
    };
    const onYes = () => {
      if (answered) return;
      end();
      yes();
    };
    const stopWaiting = this.whenFree((win) => {
      if (answered) return;
      close = this.ask(win, text, onYes, onNo);
      if (!close) {
        onNo();
        return;
      }
      timer = lazy.setTimeout(
        () => {
          timer = null;
          stopWaiting();
          close?.();
          onNo();
        },
        Services.prefs.getIntPref(ASK_PREF, DEFAULT_ASK_MS),
      );
    });
    this.cancelAsk = () => {
      // A cancel that is no answer ends the question first, so closing its prompt says no "no".
      if (!cancelIsNo) end();
      stopWaiting();
      if (close) close();
      onNo();
    };
  }

  /**
   * Applies a plan's writes to Places, in order, with the default source so that Sync uploads
   * them (Research). Places' own events of these writes start no burst (D5).
   * @param own  the file's keywords as the plan read them: a removal
   *   and a new URL that would make Firefox move or drop any other keyword are not issued
   *   (keywordsInTheWay). The plan holds such lines itself, so this is a keyword that came
   *   since the plan read Places: the apply stops, and the run plans again from Places as it is.
   */
  async apply(ops: readonly MirrorOp[], own?: readonly FileKeyword[]) {
    if (!ops.length) return;
    const B = places().bookmarks;
    // Events during the apply are forgotten (its own, and any that race it); a change that landed
    // before it (Sync, after the merge read Places) keeps its name for the run that writes it
    // (Behaviour 14, #1368).
    const before = new Map([...this.burst].map(([t, who]) => [t, new Set(who)]));
    this.applying = true;
    try {
      for (const o of ops) {
        if (o.op === "insert") this.expectWrite(o.guid, { added: true });
        else if (o.op === "update") {
          const { title, url, parentGuid } = o;
          this.expectWrite(o.guid, { title, url, parentGuid });
        } else if (o.op === "reorder") {
          // The plan lists every child, so each lands at its place in the list. A child removed
          // meanwhile closes the gap: its later siblings then read as a change from the window,
          // which at worst is put back to where the apply put it.
          o.guids.forEach((g, index) => this.expectWrite(g, { parentGuid: o.parentGuid, index }));
        }
      }
      // Runs of inserts go in as trees, one transaction per parent (insertTree appends in the
      // order given, as the plan expects); removals in one call.
      for (let i = 0; i < ops.length;) {
        const op = ops[i] as MirrorOp;
        if (op.op === "insert") {
          let j = i;
          while (j < ops.length && ops[j]?.op === "insert") j++;
          await this.insertTrees(ops.slice(i, j) as Extract<MirrorOp, { op: "insert" }>[]);
          i = j;
        } else if (op.op === "remove") {
          let j = i;
          while (j < ops.length && ops[j]?.op === "remove") j++;
          const guids = ops.slice(i, j).map((o) => (o as { guid: string }).guid);
          if (own && (await this.keywordsInTheWay(own, { remove: guids }))) {
            throw new Error("a keyword set since the plan is in the way of a removal");
          }
          await this.removeBookmarks(guids);
          i = j;
        } else if (op.op === "update") {
          const info: {
            guid: string;
            title?: string;
            url?: string;
            parentGuid?: string;
            index?: number;
          } = { guid: op.guid };
          if (op.title !== undefined) info.title = op.title;
          if (op.url !== undefined) info.url = op.url;
          if (op.parentGuid !== undefined) {
            info.parentGuid = op.parentGuid;
            info.index = B.DEFAULT_INDEX;
          }
          if (own && op.url !== undefined && (await this.keywordsInTheWay(own, { move: op }))) {
            throw new Error("a keyword set since the plan is in the way of a new URL");
          }
          await B.update(info);
          i++;
        } else {
          await B.reorder(op.parentGuid, op.guids);
          i++;
        }
      }
    } finally {
      this.applying = false;
      this.applyingWrites.clear();
      this.burst = before;
    }
  }

  /**
   * Applies keyword and tag writes of a plan (core's MetaOp), with the
   * default source so that Sync uploads them (Design decision 3); their events start no burst. A
   * keyword is fetched again before it is set, in this queue (D11): one that another URL took
   * since Places was read is not moved there, and one that the line's URL got since is not
   * replaced (Design decision 5, Behaviour 6). A keyword is
   * removed only while it is still the URL's, carries no POST data (Design decision 7) and is
   * the file's: one of `own`, or one this call set. One that Firefox gave the URL since the
   * plan read Places is the user's, whatever the plan took it for. A write that fails is
   * logged and the rest go on; the closing compare tries it again.
   * @param done  gets the keywords set, each call's writes (for the loop guard), and the
   *   keywords not set because another URL took them
   * @param own  the file's keywords: as the plan read them for the removals that go before
   *   the bookmark writes, and once those ran for the rest (keywordsBorneOut)
   * @returns for the base's record of the file's keywords (Design decision 5): `set`, each
   *   keyword this call inserted and then found in Places at its URL, so never one that was
   *   there already; `removed`, the keywords it removed
   */
  async applyMeta(
    ops: readonly MetaOp[],
    file: BookmarksSource,
    done: Pick<MetaDone, "set" | "rounds" | "taken">,
    own: readonly FileKeyword[],
  ): Promise<{ set: FileKeyword[]; removed: string[] }> {
    const did: { set: FileKeyword[]; removed: string[] } = { set: [], removed: [] };
    if (!ops.length) return did;
    const mine = new Set(own.map((k) => `${k.keyword}\0${k.url}`));
    const PU = places();
    const source = PU.bookmarks.SOURCES.DEFAULT;
    const before = new Map([...this.burst].map(([t, who]) => [t, new Set(who)]));
    const round: MetaOp[] = [];
    this.applying = true;
    try {
      for (const o of ops) {
        try {
          if (o.op === "removeKeyword") {
            const held = await PU.keywords.fetch(o.keyword);
            if (!held || held.url.href !== o.url || held.postData) continue;
            if (!mine.has(`${o.keyword}\0${o.url}`)) continue;
            await PU.keywords.remove({ keyword: o.keyword, source });
            did.removed.push(o.keyword);
          } else if (o.op === "setKeyword") {
            const held = await PU.keywords.fetch(o.keyword);
            if (held?.url.href === o.url && !held.postData) continue;
            if (held) {
              // Where it leads is not said here: a private window may have given it just now
              // (Behaviour 16). The closing compare names the URL of one that is not withheld.
              done.taken.push({
                file,
                line: o.line,
                message: `keyword ${o.keyword} belongs to another bookmark; not set`,
              });
              continue;
            }
            // The plan removed the URL's keyword where it was the file's: one that is there
            // now came since, and `keywords.insert` would replace it.
            let other: string | null = null;
            await PU.keywords.fetch({ url: o.url }, (e) => {
              if (!e.postData) other = e.keyword;
            });
            if (other !== null) {
              done.taken.push({
                file,
                line: o.line,
                message: `keyword ${o.keyword} not set: ${shownUrl(o.url)} keeps one set outside the file; remove it in Firefox to use ${o.keyword}`,
              });
              continue;
            }
            await PU.keywords.insert({ keyword: o.keyword, url: o.url, source });
            done.set.push(o);
            const now = await PU.keywords.fetch(o.keyword);
            if (now?.url.href === o.url && !now.postData) {
              did.set.push({ keyword: o.keyword, url: o.url });
              mine.add(`${o.keyword}\0${o.url}`);
            }
          } else if (o.op === "tag") {
            PU.tagging.tagURI(Services.io.newURI(o.url), [...o.tags], source);
          } else {
            PU.tagging.untagURI(Services.io.newURI(o.url), [...o.tags], source);
          }
          round.push(o);
          if (this.metaShown) this.metaShown = metaAfter(this.metaShown, o);
        } catch (e) {
          console.warn(`vimma: bookmarks.toml: ${o.op} of ${o.url} failed`, e);
        }
      }
    } finally {
      this.applying = false;
      this.burst = before;
    }
    if (round.length) done.rounds.push(round);
    return did;
  }

  /**
   * Removes bookmarks, in one call, keeping the keywords of pages without a bookmark: Firefox's
   * removal sweeps them when a removed URL has a keyword (host/bookmark-remove.mts). The mirror
   * issues no removal that would take a keyword it does not own (keywordsInTheWay).
   */
  async removeBookmarks(guids: readonly string[]) {
    await removeBookmarks(guids);
  }

  /**
   * Whether a bookmark write, issued right now, would make Firefox move or drop a keyword that
   * is not the file's (Behaviour 6), read from Places in this queue right before the write. A
   * keyword is the file's only where the plan read it as such (`own`) and Places still has it
   * there, so one given in Firefox after the plan read Places is the user's (Design decision 5).
   * - `move`: `Bookmarks.update` moves every keyword of the old URL to the new one, and deletes
   *   those the new one had (Bookmarks.sys.mjs, keywords.reassign), unless the old URL has
   *   none. The run has removed the file's own there already, so any keyword is in the way.
   * - `remove`: core's MetaState.sweptBy, on the bookmarks that go and all below them.
   *
   * Firefox decides both from its keyword cache, which a removal it failed part way leaves
   * behind the database (removeBookmarks): Places reads the cache again first, so that what
   * this check reads from the database is what Firefox will act on.
   */
  async keywordsInTheWay(
    own: readonly FileKeyword[],
    write: { move: { guid: string; url?: string } } | { remove: readonly string[] },
  ) {
    const PU = places();
    const B = PU.bookmarks;
    await PU.keywords.invalidateCachedKeywords();
    const state = new MetaState({ keywords: await this.readKeywords(), tags: new Map() });
    state.ownKeywords(own);
    if ("move" in write) {
      const from = (await B.fetch(write.move.guid))?.url?.href;
      if (from === undefined || from === normUrl(write.move.url)) return false;
      return state.foundAt(from).length > 0;
    }
    const going = new Set<string>();
    const removed = new Set<string>();
    for (const guid of write.remove) {
      const stack = [await PU.promiseBookmarksTree(guid).catch(() => null)];
      while (stack.length) {
        const n = stack.pop();
        if (!n) continue;
        going.add(n.guid);
        if (n.uri !== undefined) removed.add(normUrl(n.uri));
        stack.push(...(n.children ?? []));
      }
    }
    if (![...removed].some((url) => state.foundAt(url).length)) return false;
    const left = new Set<string>();
    for (const url of state.keywordUrls()) {
      await B.fetch({ url }, (b) => {
        if (!going.has(b.guid)) left.add(url);
      });
    }
    return state.sweptBy(removed, (url) => left.has(url)).length > 0;
  }

  /**
   * The base's record of the file's keywords after a plan's bookmark writes: those of `own`
   * that Places holds right now, at that URL and without POST data. One that Firefox took
   * elsewhere since the plan read Places is the file's no more.
   */
  async keywordsBorneOut(own: readonly FileKeyword[]): Promise<FileKeyword[] | undefined> {
    if (!own.length) return undefined;
    const state = new MetaState({ keywords: await this.readKeywords(), tags: new Map() });
    state.ownKeywords(own);
    return state.fileKeywords();
  }

  /**
   * The base kept after a failed apply, without each of the file's keywords the apply removed
   * that Places holds again where the file had set it: given back meanwhile, it is the user's,
   * and the next run must not remove it. One still gone stays in the record, so that the next
   * merge reads its absence as the file's doing, not as a removal in Firefox.
   */
  async withoutGivenBack(base: Base | null, removed: readonly string[]): Promise<Base | null> {
    const record = base?.fileKeywords;
    if (!base || !record || !removed.length) return base;
    const back = await this.keywordsBorneOut(record.filter((k) => removed.includes(k.keyword)));
    if (!back) return base;
    const fileKeywords = recordKeywords(record, { set: [], removed: back.map((k) => k.keyword) });
    const out: Base = { ...base };
    if (fileKeywords) out.fileKeywords = fileKeywords;
    else delete out.fileKeywords;
    return out;
  }

  /**
   * What the status bar keeps of the file's keywords after a run (Behaviours 6 and 7): those
   * another URL holds, and those an installed search engine's alias shadows, by line.
   * @param taken  keywords another URL took during the apply
   */
  async keywordWarnings(
    file: BookmarksSource,
    tables: readonly FileTable[],
    p: Pick<ReturnType<typeof planMirror>, "metaWarnings" | "skipped">,
    taken: readonly BookmarksFileError[],
  ): Promise<BookmarksFileError[]> {
    const out: BookmarksFileError[] = [
      ...p.metaWarnings.map((w) => ({ file, line: w.line, message: w.message })),
      // The closing compare says the same of a line whose keyword an apply left unset.
      ...taken.filter((t) => !p.metaWarnings.some((w) => w.line === t.line)),
    ];
    // A line already warned about, or a bookmarklet left out, sets no keyword.
    const quiet = new Set([...out.map((w) => w.line), ...p.skipped.map((x) => x.line)]);
    const lines: { line: number; keyword: string }[] = [];
    const seen = new Set<string>();
    const walk = (items: readonly FileItem[]) => {
      for (const i of items) {
        if (i.kind === "folder") walk(i.children);
        else if (i.meta?.keyword && !quiet.has(i.line) && !seen.has(i.meta.keyword)) {
          seen.add(i.meta.keyword);
          lines.push({ line: i.line, keyword: i.meta.keyword });
        }
      }
    };
    for (const t of tables) walk(t.children);
    for (const { line, keyword } of lines) {
      // The address bar and :open look up an engine alias before a keyword (Research).
      const engine = await lazy.SearchService.getEngineByAlias(keyword).catch(() => null);
      if (engine) {
        out.push({
          file,
          line,
          message: `keyword ${keyword} never matches: ${engine.name} has that alias`,
        });
      }
    }
    return out.sort((a, b) => a.line - b.line);
  }

  /**
   * Inserts consecutive insert operations: a new folder's own inserts go inside it, the rest
   * under their existing parents, each parent's in the order given.
   */
  async insertTrees(inserts: Extract<MirrorOp, { op: "insert" }>[]) {
    const B = places().bookmarks;
    type Child = { guid: string; title: string; type?: number; url?: string; children?: Child[] };
    const made: Map<string, Child> = new Map();
    /** existing parent → its new children */
    const roots: Map<string, Child[]> = new Map();
    for (const op of inserts) {
      const node: Child =
        op.kind === "folder"
          ? { guid: op.guid, title: op.title, type: B.TYPE_FOLDER, children: [] }
          : { guid: op.guid, title: op.title, url: op.url };
      if (op.kind === "folder") made.set(op.guid, node);
      const parent = made.get(op.parentGuid);
      if (parent) (parent.children as Child[]).push(node);
      else {
        const list = roots.get(op.parentGuid) ?? [];
        list.push(node);
        roots.set(op.parentGuid, list);
      }
    }
    for (const [guid, children] of roots) await B.insertTree({ guid, children });
  }

  /**
   * A table's folder becomes its workspace's (bookmarks decision 11), so the panel finds it.
   */
  link(name: string, folder: string) {
    const def = WorkspaceStore.definitions.workspaces.find((d) => d.name === name);
    if (!def || def.bookmarksFolder === folder) return;
    try {
      WorkspaceStore.setBookmarksFolder(def.id, folder);
    } catch (e) {
      const code = e !== null && typeof e === "object" && "code" in e ? e.code : undefined;
      if (code !== "read-only" && code !== "disabled") {
        console.error("vimma: bookmarks folder not linked", e);
      }
    }
  }
}

/**
 * What a run's applies did to keywords and tags: the keywords set (Behaviour 8), each apply's
 * writes (for the loop guard), and the keywords another URL took meanwhile.
 */
/**
 * Which window changed which bookmark since a run last handled it (onEvents, onMetaEvents):
 * `added` and `changed` from a private window, `normal` from a normal one, `meta` a keyword or
 * tags from a private one, and `seen`, each guid's last event by `windowSeq`.
 */
type Marks = {
  added: Set<string>;
  changed: Set<string>;
  normal: Set<string>;
  meta: Map<string, number>;
  seen: Map<string, number>;
};

/**
 * What a base keeps once none of its tables is mirrored: what is withheld (Behaviour 16) and
 * what a private window made (Behaviour 12), for the table that takes the folder over again;
 * null with neither.
 */
function restOf(base: Base, source: Base["source"] | null): Base | null {
  const { withheld, local } = base;
  if (!withheld && !local?.length) return null;
  return {
    version: 1,
    source: source ?? base.source,
    tables: [],
    ...(local?.length ? { local } : {}),
    ...(withheld ? { withheld } : {}),
  };
}

/** `removed`: the file's keywords the run removed, which are the file's no more. */
type MetaDone = {
  set: MetaOp[];
  rounds: MetaOp[][];
  taken: BookmarksFileError[];
  removed: string[];
};

/** A URL in a notice: at most 80 characters, as core's bookmarks-meta.ts shows one (ECHO). */
function shownUrl(url: string) {
  return url.length > 80 ? `${url.slice(0, 80)}…` : url;
}

/**
 * The notice of the keywords a load set (Behaviour 8), by table, each with the host it leads to:
 * `bookmarks.toml: keywords set in work: g → vimma.dev, mdn → developer.mozilla.org`. Past
 * SHOWN_KEYWORDS the rest are counted.
 */
export function keywordsNotice(set: readonly MetaOp[], file: string) {
  const keywords = set.filter((o) => o.op === "setKeyword");
  const byTable = new Map<string, string[]>();
  for (const o of keywords.slice(0, SHOWN_KEYWORDS)) {
    const u = URL.parse(o.url);
    const to = u?.host || u?.protocol || shownUrl(o.url);
    const list = byTable.get(o.table) ?? [];
    list.push(`${o.keyword} → ${to}`);
    byTable.set(o.table, list);
  }
  const parts = [...byTable].map(
    ([t, list], i) => `${i ? "in" : "keywords set in"} ${t}: ${list.join(", ")}`,
  );
  const more = keywords.length - SHOWN_KEYWORDS;
  return `${file}: ${parts.join("; ")}${more > 0 ? `, and ${more} more` : ""}`;
}

/**
 * A Places item as the file writes it: a bookmark, or a folder with its bookmarks and folders;
 * null for a separator.
 */
function treeNode(n: PlacesNode): TreeNode | null {
  const B = places().bookmarks;
  if (n.typeCode === B.TYPE_BOOKMARK) {
    return { ...(n.guid ? { guid: n.guid } : {}), title: n.title ?? "", url: n.uri ?? "" };
  }
  if (n.typeCode !== B.TYPE_FOLDER) return null;
  const children: TreeNode[] = [];
  for (const c of n.children ?? []) {
    const t = treeNode(c);
    if (t) children.push(t);
  }
  return { ...(n.guid ? { guid: n.guid } : {}), title: n.title ?? "", children };
}

/** Whether Places made a new database at this start (D17): Firefox may have restored a backup. */
function placesDatabaseIsNew() {
  // DATABASE_STATUS_CREATE and DATABASE_STATUS_CORRUPT (nsINavHistoryService.idl).
  const status = places().history.databaseStatus;
  return status === 1 || status === 2;
}

type LibraryCommands = {
  showPlacesOrganizer: (...args: unknown[]) => unknown;
};

/** A browser window, as far as the bookmark editors' tracking reads it. */
type EditorWindow = Window & {
  PlacesCommandHook?: LibraryCommands;
  gEditItemOverlay?: { bookmarkState?: object | null };
};

/** the browser window that last opened or raised the Library */
let libraryFrom: WeakRef<Window> | null = null;

/**
 * How long after a private window's bookmark panel was hidden a change still counts as that
 * window's: the panel saves after it is hidden, and after reading and writing its list of
 * recent folders (StarUI._handlePopupHiddenEvent, browser-places.js).
 */
const PANEL_SETTLE_MS = 1000;

/** when a private window's bookmark panel was last hidden (ChromeUtils.now) */
let privatePanelHidden = -Infinity;
/** the saves of Firefox's bookmark editors that are under way for a private window */
let privateSaves = 0;
/** what a private window's bookmark panel or dialog edits */
const privateStates = new WeakSet<object>();
/** what the Library edits */
const libraryStates = new WeakSet<object>();
/** the bookmark dialogs that are open or saving: what each was given, and its parent window */
const bookmarkDialogs = new Set<{ info: { bookmarkState?: unknown }; parent: Window | null }>();
/** whether Firefox's bookmark editors are tracked; "failed": they could not be */
let editors: "untracked" | "tracked" | "failed" = "untracked";

/**
 * Tracks which window Firefox's bookmark editors save for (Behaviour 12). Each saves after the
 * user is done, by when another window may have the focus: the star's panel once it is hidden,
 * which losing the focus does (StarUI._handlePopupHiddenEvent); the Library when a field loses
 * the focus (its `change`, editBookmark.js); the properties dialog after it closed
 * (PlacesUIUtils.showBookmarkDialog). All of them save through one class,
 * PlacesUIUtils.BookmarkState, which the Library makes with `autosave`, and every dialog is
 * opened by showBookmarkDialog with its parent window, so both are replaced with ones that
 * note the window: no upstream file changes. Each browser window is watched for its panel
 * hiding, and for opening or raising the Library: there is one Library window, and
 * PlacesCommandHook.showPlacesOrganizer only focuses it when it is open, so its `opener` stays
 * the window that first opened it (browser-places.js); every way Firefox opens the Library (its
 * key, menus and the bookmarks button) goes through that function.
 */
function trackBookmarkEditors() {
  if (editors !== "untracked") return;
  try {
    const { PlacesUIUtils } = ChromeUtils.importESModule(
      "moz-src:///browser/components/places/PlacesUIUtils.sys.mjs",
    );
    const State = PlacesUIUtils.BookmarkState;
    const show = PlacesUIUtils.showBookmarkDialog;
    if (typeof State?.prototype?.save !== "function" || typeof show !== "function") {
      throw new Error("PlacesUIUtils has no BookmarkState.save or showBookmarkDialog");
    }
    PlacesUIUtils.BookmarkState = class extends State {
      constructor(options: { autosave?: boolean }) {
        super(options);
        // The panel or dialog being opened belongs to the focused window, whatever else is
        // being saved. The Library's are judged at each save: another window may have raised
        // it since.
        if (options?.autosave) libraryStates.add(this);
        else if (focusedOrUnknownIsPrivate()) privateStates.add(this);
      }

      override async save() {
        if (!saveIsPrivate(this)) return super.save();
        // Places tells of each change before the save's promise settles.
        privateSaves++;
        try {
          return await super.save();
        } finally {
          privateSaves--;
        }
      }
    };
    PlacesUIUtils.showBookmarkDialog = async function (info, parent = null) {
      // The parent the original would pick (PlacesUIUtils.sys.mjs).
      const dialog = { info, parent: parent ?? Services.wm.getMostRecentWindow(null) };
      bookmarkDialogs.add(dialog);
      try {
        return await show.call(this, info, dialog.parent);
      } finally {
        bookmarkDialogs.delete(dialog);
      }
    };
    editors = "tracked";
  } catch (e) {
    editors = "failed";
    console.error(
      "vimma: Firefox's bookmark editors are not tracked, so while a private window is open " +
        "every bookmark change counts as private",
      e,
    );
  }
  const hooked = new WeakSet<Window>();
  const hook = (win: EditorWindow) => {
    if (hooked.has(win)) return;
    hooked.add(win);
    // Capturing at the window: before StarUI's own listener takes the edits off the panel.
    win.addEventListener(
      "popuphidden",
      (event) => {
        try {
          if ((event.target as Element | null)?.id !== "editBookmarkPanel") return;
          if (!isPrivate(win as unknown as BrowserWindow)) return;
          privatePanelHidden = ChromeUtils.now();
          const state = win.gEditItemOverlay?.bookmarkState;
          if (state) privateStates.add(state);
        } catch (e) {
          console.error("vimma: a hidden bookmark panel's window is unknown", e);
          privatePanelHidden = ChromeUtils.now();
        }
      },
      true,
    );
    const commands = win.PlacesCommandHook;
    if (!commands) return;
    const show = commands.showPlacesOrganizer;
    commands.showPlacesOrganizer = function (...args: unknown[]) {
      libraryFrom = new WeakRef(win);
      return show.apply(this, args);
    };
  };
  for (const win of Services.wm.getEnumerator("navigator:browser")) hook(win);
  Services.obs.addObserver(
    (win) => hook(win as unknown as EditorWindow),
    "browser-delayed-startup-finished",
  );
}

/**
 * Whether a save of one of Firefox's bookmark editors is a private window's, asked as the save
 * starts: the Library's by the window that last opened or raised it, a dialog's by its parent,
 * a panel's by its own window. An editor that is not known to be a private window's is judged
 * as any change is (changeWindowIsPrivate), so this only adds to what counts as private.
 */
function saveIsPrivate(state: object) {
  try {
    if (privateStates.has(state)) return true;
    if (libraryStates.has(state)) {
      if (ownerIsPrivate(Services.wm.getMostRecentWindow("Places:Organizer"))) return true;
    }
    for (const dialog of bookmarkDialogs) {
      if (dialog.info?.bookmarkState === state && ownerIsPrivate(dialog.parent)) return true;
    }
    return changeWindowIsPrivate();
  } catch (e) {
    console.warn("vimma: the window of a bookmark editor is unknown, so counted private", e);
    return true;
  }
}

/** focusedIsPrivate, failing closed. */
function focusedOrUnknownIsPrivate() {
  try {
    return focusedIsPrivate();
  } catch (e) {
    console.warn("vimma: the window of a bookmark editor is unknown, so counted private", e);
    return true;
  }
}

/** Whether a private window's bookmark panel is open, or was hidden a moment ago. */
function privatePanel(settleMs: number) {
  if (ChromeUtils.now() - privatePanelHidden < settleMs) return true;
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    const panel = win.document.getElementById("editBookmarkPanel") as XULPopupElement | null;
    if (panel && panel.state !== "closed" && isPrivate(win)) return true;
  }
  return false;
}

function anyPrivateWindow() {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (isPrivate(win)) return true;
  }
  return false;
}

/**
 * Whether `start` is, or belongs to, a private window: up its openers to a browser window, the
 * Library counting as the browser window that last opened or raised it. Undefined when no
 * browser window is found this way.
 */
function ownerIsPrivate(start: Window | null) {
  let win = start;
  for (let hops = 0; win && hops < 8; hops++) {
    if (isPrivate(win as BrowserWindow)) return true;
    const type = win.document?.documentElement?.getAttribute("windowtype");
    if (type === "navigator:browser") return false;
    const from = type === "Places:Organizer" ? libraryFrom?.deref() : undefined;
    win = (from && !from.closed ? from : win.opener) as Window | null;
  }
  return undefined;
}

/**
 * Whether the focused window is, or belongs to, a private one: the focused window, else the
 * most recent of any type, and up its openers to a browser window. The Library and the bookmark
 * dialogs are windows of their own, so the most recent browser window would name a private
 * window that is merely behind them. When no browser window is found this way, the most recent
 * browser window decides.
 */
function focusedIsPrivate() {
  const known = ownerIsPrivate(
    Services.focus.activeWindow ?? Services.wm.getMostRecentWindow(null),
  );
  if (known !== undefined) return known;
  const recent = recentWindow();
  return !!recent && isPrivate(recent);
}

/**
 * Whether a Places change came from a private window (Behaviour 12). It does while one of
 * Firefox's bookmark editors saves for a private window, and while a private window's bookmark
 * panel is open or was hidden within `settleMs`: those saves land after the editor's window may
 * have lost the focus (trackBookmarkEditors). Otherwise the focused window decides
 * (focusedIsPrivate). When a check throws, the change counts as private, so that it fails
 * closed; when the editors could not be tracked, it does while any private window is open.
 */
function changeWindowIsPrivate(settleMs = PANEL_SETTLE_MS) {
  try {
    if (privateSaves > 0 || privatePanel(settleMs)) return true;
    if (editors === "failed" && anyPrivateWindow()) return true;
    return focusedIsPrivate();
  } catch (e) {
    console.warn("vimma: the window of a bookmark change is unknown, so counted private", e);
    return true;
  }
}

function isPrivate(win: BrowserWindow) {
  const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
    "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  );
  return PrivateBrowsingUtils.isWindowPrivate(win);
}

/**
 * A y/N for a command the user typed: in its window's prompt line, ignoring keys for a moment
 * as it shows, since it shows only after the export is computed (seconds on a large profile),
 * when a key meant for the page may be on its way.
 */
function confirmInWindow(
  win: BrowserWindow | null,
  question: string,
  yes: () => void,
  no: () => void,
) {
  return win ? VimmaHost.ask(win, question, yes, no, { settleMs: ASK_SETTLE_MS }) : null;
}

/**
 * The file in a new tab, read-only, as `:config` opens config.toml.
 */
function openInTab(win: BrowserWindow, path: string) {
  openUrl(win, `view-source:${PathUtils.toFileURI(path)}`, "tab");
}

/** Resolves once Places' browser start-up is done, its startup restore included (D17). */
function placesInitComplete(): Promise<void> {
  const { PlacesBrowserStartup } = ChromeUtils.importESModule(
    "moz-src:///browser/components/places/PlacesBrowserStartup.sys.mjs",
  );
  if (PlacesBrowserStartup._placesBrowserInitComplete) return Promise.resolve();
  return new Promise((resolve) => {
    const topic = "places-browser-init-complete";
    const observer = () => {
      Services.obs.removeObserver(observer, topic);
      resolve(undefined);
    };
    Services.obs.addObserver(observer, topic);
  });
}

/** The most recently used normal window, which the notices and questions go to. */
function recentWindow() {
  return Services.wm.getMostRecentWindow("navigator:browser") as BrowserWindow | null;
}

function sayInRecentWindow(text: string) {
  const win = recentWindow();
  if (win) VimmaHost.say(win, text);
}

/**
 * @param win  the window the question waited on
 */
function askInWindow(win: BrowserWindow | null, question: string, yes: () => void, no: () => void) {
  return win ? VimmaHost.ask(win, question, yes, no, { settleMs: ASK_SETTLE_MS }) : null;
}

/**
 * Runs `fn` with the most recent window once its prompt line and command line are closed and
 * no page field there has the keys: at once, or on the window's next state change that leaves
 * it free. If that window closes or loses focus meanwhile, the most recent one is taken again.
 * `fn` gets null when there is no window.
 * @returns stops waiting
 */
function whenRecentWindowFree(fn: (win: BrowserWindow | null) => void): () => void {
  let done = false;
  let cleanup = () => {};
  const run = (win: BrowserWindow | null) => {
    if (done) return;
    done = true;
    cleanup();
    fn(win);
  };
  const attempt = () => {
    cleanup();
    if (done) return;
    const win = recentWindow();
    if (!win || !VimmaHost.promptBusy(win)) {
      run(win);
      return;
    }
    const off = VimmaHost.onStateChange(win, () => {
      if (!VimmaHost.promptBusy(win)) run(win);
    });
    const moved = () => attempt();
    win.addEventListener("unload", moved);
    win.addEventListener("deactivate", moved);
    cleanup = () => {
      off();
      win.removeEventListener("unload", moved);
      win.removeEventListener("deactivate", moved);
      cleanup = () => {};
    };
  };
  attempt();
  return () => {
    done = true;
    cleanup();
  };
}
