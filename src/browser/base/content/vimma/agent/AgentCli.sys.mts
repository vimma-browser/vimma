/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// An agent CLI run by the built-in agent's chat window (docs/specs/builtin-agent-cli.md C2-C10;
// security.md C2's third exception). One task is one run: the program setup confirmed, checked
// again before each run (C4), started with Subprocess and no shell, its arguments from
// core agent-cli.ts's fixed builder, the task on stdin, in a new empty 0700 folder that goes
// when the run ends (C6). Its only MCP server is `vimma-ctl mcp`, which reaches the browser with
// a one-time ticket bound to the conversation's gate connection (C1, C3): the ticket travels in
// the MCP configuration's `env`, a 0600 file in that folder, never in a command line. The
// stream it prints becomes the transcript's replies and own-tool lines; its steps in the
// browser are the gate's. A stop revokes the ticket, closing its connection, before the
// process is signalled (C9).

import {
  CLIS,
  CLI_IDS,
  CLI_STREAM_LIMITS,
  KILL_GRACE_MS,
  launchdPath,
  LOGIN_PATH_LIMIT,
  LOGIN_PATH_MS,
  loginPathArgs,
  loginPathFrom,
  MAX_MINUTES,
  besideBinary,
  cliEnvironment,
  cliRunEnvironment,
  dispatcherOf,
  dispatcherProblem,
  cliEndText,
  cliLoginHint,
  exitText,
  geminiLeftover,
  geminiProjects,
  KeptReads,
  keptRead,
  pathProblem,
  refusedText,
  searchFolders,
  shimText,
  taskPrompt,
  VERSION_MS,
  versionText,
} from "../core/agent-cli.mjs";
import { toolResult } from "../core/agent-results.mjs";
import { AgentTabOwners } from "../ctl/agent-commands.mjs";
import { endProcess } from "../services/end-process.mjs";

import type { Budget, Exceeded } from "../core/agent-budget.mjs";
import type { CliEvent, CliInfo } from "../core/agent-cli.mjs";
import type { TaskResult } from "../core/agent-loop.mjs";
import type { ToolsProfile } from "../core/agent-tools.mjs";
import type { AgentProviderConfig } from "../core/config.mjs";
import type { AgentConn } from "../ctl/agent-commands.mjs";

type LazyName =
  | "AgentDownloads"
  | "clearInterval"
  | "clearTimeout"
  | "FileUtils"
  | "setInterval"
  | "setTimeout"
  | "Subprocess"
  | "VimmaControl";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
  AgentDownloads: "chrome://browser/content/vimma/ctl/AgentDownloads.sys.mjs",
  clearInterval: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  FileUtils: "resource://gre/modules/FileUtils.sys.mjs",
  setInterval: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  Subprocess: "resource://gre/modules/Subprocess.sys.mjs",
  VimmaControl: "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
});

/**
 * On by default (builtin-agent-cli, Delivery): false turns every agent CLI off, so that none can
 * be set up, listed or started, without a new release.
 */
export const CLI_ENABLED_PREF = "vimma.agent.cli.enabled";
/** The program setup confirmed for a CLI (C4): a pref, never config.toml. */
export const pathPref = (id: string) => `vimma.agent.cli.${id}.path`;
/**
 * Where `vimma-ctl` is when it is not next to Vimma's binary (a build from source, tests); it
 * is checked as the CLI's own program is, since the CLI runs it with the ticket.
 */
export const VIMMA_CTL_PREF = "vimma.agent.cli.vimmaCtl";
/** How long a CLI may take to list its MCP servers before a run, and how much of it is read. */
const SERVERS_MS = 15_000;
const SERVERS_LIST_CHARS = 256 * 1024;
/** How often the status bar's minutes move while a run lasts. */
const TICK_MS = 30_000;
/** How long a CLI has to exit after its work is done, and its output to drain after that. */
const EXIT_GRACE_MS = 2000;

/** The most of one of a CLI's own configuration files read for its server names (D7). */
const USER_CONFIG_BYTES = 1024 * 1024;
/** The most of those files read in one folder, so a folder of thousands holds no run. */
const USER_CONFIG_FILES = 64;

/** How often, and how many times, a run waits for Gemini CLI's lock on its registry. */
const LOCK_WAIT_MS = 100;
const LOCK_TRIES = 50;

/** The mark a run's folder holds: the process id of the Vimma that runs it. */
const RUN_MARK = ".vimma-run";
/**
 * A run folder older than this is a leftover whoever made it: a run ends within its
 * `max_minutes`, at most a day, and the time to clean up after it. Where no process can be asked
 * about (no /proc, macOS), this is the only rule.
 */
const RUN_LIFE_MS = (MAX_MINUTES + 60) * 60_000;
/** Run folders of this Vimma's that are going. */
const liveRuns: Set<string> = new Set();

/**
 * Each conversation's kept page reads, by its gate connection (agent-chat-v2 Behaviours 24-25,
 * V16): in memory only, so a restart drops them; `forgetReads` drops them on `C`, a change of
 * model and a deleted conversation, and a tab's close drops its read.
 */
const kept: Map<string, KeptReads> = new Map();
/**
 * The tabs whose close is listened for, one listener each, with the conversations that keep a
 * read of it and the id it was read under.
 */
const readTabs: WeakMap<MozTabbrowserTab, Map<string, string>> = new WeakMap();

/**
 * A `vimma_read_page` result on its way to conversation `conn`'s CLI, kept for its next run.
 */
function keepRead(conn: string, args: Record<string, unknown>, result: unknown) {
  const id = typeof args.tab === "string" ? args.tab : "";
  const text = id ? keptRead(toolResult("vimma_read_page", args, result)) : null;
  const tab = text === null ? null : AgentTabOwners.find(conn, id);
  if (text === null || !tab) return;
  let reads = kept.get(conn);
  if (!reads) kept.set(conn, (reads = new KeptReads()));
  reads.keep(id, text);
  let readers = readTabs.get(tab);
  if (!readers) {
    const by = (readers = new Map());
    readTabs.set(tab, by);
    tab.addEventListener(
      "TabClose",
      () => {
        for (const [c, i] of by) kept.get(c)?.drop(i);
        readTabs.delete(tab);
      },
      { once: true },
    );
  }
  readers.set(conn, id);
}

/**
 * The reads conversation `conn`'s next run is given, newest first: those of tabs it still owns.
 */
function keptReads(conn: string) {
  const reads = kept.get(conn);
  if (!reads) return [];
  // A tab given away, released or moved since is no longer the conversation's own.
  const owned = reads.newest((id) => !!AgentTabOwners.find(conn, id));
  if (!reads.size) kept.delete(conn);
  return owned;
}

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const delay = (ms: number) => new Promise((resolve) => lazy.setTimeout(resolve, ms));

type RunEvent = CliEvent | { type: "tick" };

/**
 * Whether a refused file tool's rule may be named (agent-chat-v2 V30, #1728): a path rule covers
 * a folder's whole tree, so only a regular file's is, or, for a write (`create`), a file that
 * does not exist yet. A folder or anything else keeps the plain line.
 */
async function ruleFileHolds({ path, create }: { path: string; create: boolean }) {
  try {
    return (await IOUtils.stat(path)).type === "regular";
  } catch (e) {
    // IOUtils rejects with a DOMException named NotFoundError for a missing file.
    return create && (e as Thrown)?.name === "NotFoundError";
  }
}

/** A file that passes every check, for a check that fails before the file is read. */
const SOUND = Object.freeze({
  absolute: true,
  regular: true,
  executable: true,
  owner: "user" as const,
  othersWrite: false,
  dirOwner: "user" as const,
  dirOthersWrite: false,
});

function whose(uid: number): "user" | "root" | "other" {
  const me = lazy.AgentDownloads.ownerAndMode(PathUtils.profileDir)?.uid;
  return me !== undefined && uid === me ? "user" : uid === 0 ? "root" : "other";
}

/**
 * Whose a file is and who may write it, from its owner's uid and its mode (statx or lstat,
 * which keep the sticky bit IOUtils.stat drops): the user's (the profile's owner), root's or
 * another user's. Null when it cannot be read, which no check accepts.
 */
function ownership(
  path: string,
): { owner: "user" | "root" | "other"; othersWrite: boolean; sticky: boolean } | null {
  const me = lazy.AgentDownloads.ownerAndMode(PathUtils.profileDir)?.uid;
  const s = lazy.AgentDownloads.ownerAndMode(path);
  if (!s || me === undefined) return null;
  return {
    owner: whose(s.uid),
    othersWrite: (s.mode & 0o022) !== 0,
    sticky: (s.mode & 0o1000) !== 0,
  };
}

/**
 * Folders judged together (C4): one that another user owns, or that others may write and that
 * is not sticky, could have an entry swapped under it. A sticky folder (as /tmp is) lets nobody
 * but its entry's owner replace that entry, whose owner is judged on its own. With `strict` a
 * sticky folder counts too, since another user may add a file of their own to it.
 */
function judgeDirs(
  dirs: Iterable<string>,
  strict = false,
): { dirOwner: "user" | "root" | "other"; dirOthersWrite: boolean } {
  let dirOwner: "user" | "root" | "other" = "user";
  let dirOthersWrite = false;
  for (const dir of dirs) {
    const o = ownership(dir);
    if (!o || o.owner === "other") dirOwner = "other";
    else if (o.othersWrite && (strict || !o.sticky)) dirOthersWrite = true;
  }
  return { dirOwner, dirOthersWrite };
}

/** Every folder from `path`'s up to `/` (`judgeDirs`). */
function folders(path: string, strict = false) {
  const dirs = [];
  for (let dir = PathUtils.parent(path); dir; dir = PathUtils.parent(dir)) dirs.push(dir);
  return judgeDirs(dirs, strict);
}

/** The most links one path may pass through, as the kernel's ELOOP limit is. */
const MAX_LINKS = 40;

/**
 * `path` resolved one entry at a time, as the kernel resolves it (C4): the file it ends at, every
 * real folder an entry was looked up in, and whether a link on the way is another user's. A
 * link's own mode means nothing; who may repoint it is its folder's matter and its owner's, so
 * the folders of every link, of every hop of a chain of links and of the file itself are judged
 * alike. Null when an entry is missing or cannot be read.
 * @param path  absolute
 */
function resolve(path: string): {
  real: string;
  dirs: Set<string>;
  links: { dir: string; owner: "user" | "root" | "other" }[];
} | null {
  const todo = path.split("/").filter(Boolean);
  let cur = "/";
  const dirs: Set<string> = new Set();
  const links: { dir: string; owner: "user" | "root" | "other" }[] = [];
  let hops = 0;
  while (todo.length) {
    const name = todo.shift() as string;
    if (name === ".") continue;
    if (name === "..") {
      cur = PathUtils.parent(cur) ?? "/";
      continue;
    }
    const next = PathUtils.join(cur, name);
    dirs.add(cur);
    const s = lazy.AgentDownloads.ownerAndMode(next);
    if (!s) return null;
    if (!s.isLink) {
      cur = next;
      continue;
    }
    if (++hops > MAX_LINKS) return null;
    links.push({ dir: cur, owner: whose(s.uid) });
    const target = lazy.AgentDownloads.readLink(next);
    if (target === null) return null;
    if (target.startsWith("/")) cur = "/";
    todo.unshift(...target.split("/").filter(Boolean));
  }
  return { real: cur, dirs, links };
}

/**
 * The program at `path`, checked as C4 says: the file the path resolves to, every link on the
 * way and every folder the path passes through. Resolves to `path` itself, which is what runs,
 * so a version manager's shim sees the name it dispatches on and an upgrade behind a link is
 * followed; `real` is the file, and `dispatcher` its name when it runs a tool by the name it is
 * started as (`dispatcherOf`). With `cli`, a dispatcher reached other than through a link named
 * as the CLI is refused: started as itself, it cannot tell which tool to run. `trusted`, the
 * folders on the way to Vimma's binary, are skipped as `besideBinary` says (vimma-ctl beside
 * the binary, findVimmaCtl).
 */
async function inspect(
  path: string,
  {
    trusted = null,
    cli,
  }: {
    trusted?: { binDir: string; dirs: Iterable<string> } | null;
    cli?: CliInfo | null;
  } = {},
): Promise<{ path: string; real: string; dispatcher: string | null } | { problem: string }> {
  try {
    if (!PathUtils.isAbsolute(path)) {
      return { problem: pathProblem({ ...SOUND, absolute: false }) as string };
    }
    const walked = resolve(path);
    if (!walked) return { problem: "it does not exist" };
    const { real } = walked;
    const judged = besideBinary({ realDir: PathUtils.parent(real), ...walked }, trusted);
    const stat = await IOUtils.stat(real);
    const file = new lazy.FileUtils.File(real);
    const own = ownership(real);
    const problem = pathProblem({
      absolute: true,
      regular: stat.type === "regular",
      executable: file.isExecutable(),
      owner: own?.owner ?? "other",
      othersWrite: own?.othersWrite ?? true,
      ...judgeDirs(judged.dirs),
      linkOwner: judged.linkOwner,
    });
    if (problem) return { problem };
    const dispatcher = cli ? dispatcherOf(cli, PathUtils.filename(real)) : null;
    if (cli && dispatcher && PathUtils.filename(path) !== cli.bin) {
      return { problem: dispatcherProblem(cli, dispatcher) };
    }
    return { path, real, dispatcher };
  } catch {
    return { problem: "it does not exist" };
  }
}

/** Test-only: null follows the platform; true or false stands in for macOS or for Linux. */
let macOverride: boolean | null = null;
/**
 * The login shell's PATH for this session (C4, Since changed): asked once, its answer or its
 * lack kept until Vimma restarts, so a slow shell delays one search, not every task.
 */
let loginPath: Promise<string[] | null> | null = null;

/** What the login shell's time limit resolves to, apart from any answer. */
const LATE = Symbol("late");

const onMac = () => macOverride ?? Services.appinfo.OS === "Darwin";

/**
 * The PATH the login shell prints (C4, Since changed: issue #1518), or null: `$SHELL`, checked as
 * the CLI's program is, run with `-l -i -c` and a fixed command (`loginPathArgs`), the CLI's
 * environment, no input, in the home folder, and killed after LOGIN_PATH_MS. Its output is read
 * only until the closing mark, so a daemon a startup file leaves holding it does not hold this.
 */
async function askLoginShell(): Promise<string[] | null> {
  const shell = Services.env.get("SHELL");
  if (!shell) return null;
  const checked = await inspect(shell);
  if (!("path" in checked)) return null;
  const mark = Services.uuid
    .generateUUID()
    .toString()
    .replace(/[^0-9a-f]/g, "");
  let timer: number | undefined;
  try {
    const proc = await lazy.Subprocess.call({
      command: checked.path,
      arguments: loginPathArgs(mark),
      environment: cliEnvironment(lazy.Subprocess.getEnvironment()),
      workdir: Services.dirsvc.get("Home", Ci.nsIFile).path,
      stderr: "pipe",
    });
    proc.stdin.close().catch(() => {});
    tail(proc.stderr).catch(() => {});
    const out = proc.stdout as SubprocessInputPipe;
    const read = (async () => {
      let text = "";
      for (let s; (s = await out.readString());) {
        // Twice the longest PATH, for the marks and a banner's end around it.
        text = (text + s).slice(-2 * LOGIN_PATH_LIMIT);
        // Both marks are in: the shell's answer is whole.
        if (text.split(`${mark}\n`).length > 2) break;
      }
      return loginPathFrom(text, mark);
    })();
    const late = new Promise((resolve) => {
      timer = lazy.setTimeout(() => resolve(LATE), LOGIN_PATH_MS);
    });
    const got = await Promise.race([read.catch(() => null), late]);
    // Read no more: a shell that keeps printing would block on a full pipe, and a child that
    // holds the pipe open would keep the read waiting.
    out.close().catch(() => {});
    if (got !== LATE) return got as string[] | null;
    endProcess(proc);
    return null;
  } catch {
    return null;
  } finally {
    lazy.clearTimeout(timer);
  }
}

/**
 * The folders setup searches, in order, which are the CLI's PATH too: Vimma's own PATH, and on
 * macOS the login shell's first and the usual install folders after (`searchFolders`).
 */
async function searchPath(): Promise<string[]> {
  const env = Services.env.get("PATH");
  if (!onMac()) return env.split(":");
  const home = Services.dirsvc.get("Home", Ci.nsIFile).path;
  if (!launchdPath(env)) return searchFolders({ login: null, env, home });
  loginPath ??= askLoginShell();
  return searchFolders({ login: await loginPath, env, home });
}

/**
 * The environment a CLI and its version call run with (C5): Vimma's own without the browser's
 * variables, and on macOS the PATH setup searched, so a script's interpreter is found as it is
 * in a terminal.
 */
async function runEnvironment() {
  const env = cliEnvironment(lazy.Subprocess.getEnvironment());
  if (onMac()) env.PATH = (await searchPath()).join(":");
  return env;
}

/**
 * Every `bin` on the search path, in its order, once each: setup lists one of them
 * (Behaviour 1).
 */
async function onPath(bin: string): Promise<string[]> {
  const out: string[] = [];
  for (const dir of await searchPath()) {
    if (!PathUtils.isAbsolute(dir)) continue;
    const path = PathUtils.join(dir, bin);
    if (out.includes(path)) continue;
    try {
      const file = new lazy.FileUtils.File(path);
      if (file.exists() && file.isFile() && file.isExecutable()) out.push(path);
    } catch {
      // Not a file it can run: the next.
    }
  }
  return out;
}

/**
 * Where a run's folder goes (C6): a folder of the user's, outside the profile, with no folder
 * above it another user can write, because Claude Code reads its project instruction files
 * from every folder above its working folder, so a file planted in a shared /tmp would steer
 * every run. `$XDG_RUNTIME_DIR` (the user's own, 0700, under root's /run) when there is one,
 * else `~/.cache/vimma-agent-cli`, made 0700.
 */
async function runBase(): Promise<string> {
  const runtime = Services.env.get("XDG_RUNTIME_DIR");
  const home = Services.dirsvc.get("Home", Ci.nsIFile).path;
  const base =
    runtime && PathUtils.isAbsolute(runtime)
      ? runtime
      : PathUtils.join(home, ".cache", "vimma-agent-cli");
  if (!runtime) {
    await IOUtils.makeDirectory(base, { permissions: 0o700, ignoreExisting: true });
  }
  const own = ownership(base);
  const above = folders(base, true);
  if (
    own?.owner !== "user" ||
    own.othersWrite ||
    above.dirOwner === "other" ||
    above.dirOthersWrite
  ) {
    throw new Error(`${base} is not a private folder of yours`);
  }
  return base;
}

/**
 * The folders runs are made in (`runBase`), without making one, as the paths they name and as
 * they resolve: Gemini CLI records its working directory as the kernel gives it, links resolved.
 */
function runBases(): string[] {
  const runtime = Services.env.get("XDG_RUNTIME_DIR");
  const home = Services.dirsvc.get("Home", Ci.nsIFile).path;
  const bases = [PathUtils.join(home, ".cache", "vimma-agent-cli")];
  if (runtime && PathUtils.isAbsolute(runtime)) bases.unshift(runtime);
  return [...new Set(bases.flatMap((b) => [b, resolve(b)?.real ?? b]))];
}

/** Gemini CLI's own folder, where it finds it: GEMINI_CLI_HOME, else the home folder. */
function geminiDir() {
  const home = Services.env.get("GEMINI_CLI_HOME") || Services.dirsvc.get("Home", Ci.nsIFile).path;
  return PathUtils.isAbsolute(home) ? PathUtils.join(home, ".gemini") : null;
}

/**
 * Removes what Gemini CLI recorded of the runs of Vimma's that `ours` picks (C5, Since changed):
 * each one's project folder in `tmp/` (its session files, the whole conversation with the page
 * text) and in `history/`, and its entry in `projects.json`. A folder goes only when its
 * `.project_root` marker names a run `ours` picks, so no project of the user's is ever touched,
 * whatever the registry says. The registry is edited under Gemini CLI's own lock (a folder
 * beside it, proper-lockfile's), waited for and never broken; if it stays locked the entry
 * waits for the next clean-up, while the folders still go.
 */
async function cleanGemini(ours: (path: string) => boolean) {
  const root = geminiDir();
  if (!root || !(await IOUtils.exists(root))) return;
  for (const kind of ["tmp", "history"]) {
    const dir = PathUtils.join(root, kind);
    let children: string[];
    try {
      children = await IOUtils.getChildren(dir);
    } catch {
      continue;
    }
    for (const child of children) {
      let owner;
      try {
        owner = (await IOUtils.readUTF8(PathUtils.join(child, ".project_root"))).trim();
      } catch {
        continue;
      }
      if (ours(owner)) await IOUtils.remove(child, { recursive: true, ignoreAbsent: true });
    }
  }
  const registry = PathUtils.join(root, "projects.json");
  if (!(await IOUtils.exists(registry))) return;
  // A link (a dotfile manager's) is locked and written at the file it leads to by Gemini CLI;
  // a rename here would replace the link, under a lock Gemini CLI does not take. Its entry stays.
  if (lazy.AgentDownloads.ownerAndMode(registry)?.isLink !== false) return;
  const lock = `${registry}.lock`;
  let locked = false;
  for (let i = 0; i < LOCK_TRIES && !locked; i++) {
    try {
      await IOUtils.makeDirectory(lock, { ignoreExisting: false, createAncestors: false });
      locked = true;
    } catch (e) {
      if ((e as Thrown)?.name !== "NoModificationAllowedError") return;
      await delay(LOCK_WAIT_MS);
    }
  }
  if (!locked) return;
  try {
    const edited = geminiProjects(await IOUtils.readUTF8(registry), ours);
    if (edited.text !== null) {
      const { permissions } = await IOUtils.stat(registry);
      await IOUtils.writeUTF8(registry, edited.text, { tmpPath: `${registry}.vimma.tmp` });
      await IOUtils.setPermissions(registry, permissions, false);
    }
  } finally {
    await IOUtils.remove(lock, { ignoreAbsent: true });
  }
}

/**
 * Whether a run folder is a leftover (C5): not a run of this Vimma's that is going, and either
 * marked by a process that is gone, or older than any run lasts. A run of another Vimma that is
 * going has a process that is not gone, and is young.
 */
async function deadRun(dir: string) {
  if (liveRuns.has(dir)) return false;
  try {
    const { lastModified } = await IOUtils.stat(dir);
    if (Date.now() - lastModified > RUN_LIFE_MS) return true;
    const pid = Number.parseInt(await IOUtils.readUTF8(PathUtils.join(dir, RUN_MARK)), 10);
    if (pid === Services.appinfo.processID) return true;
    if (!Number.isInteger(pid) || pid <= 0 || !(await IOUtils.exists("/proc/self"))) return false;
    return !(await IOUtils.exists(`/proc/${pid}`));
  } catch {
    return false;
  }
}

/**
 * A regular file's text, else null: null too past `limit` bytes, or with `cut` its first
 * `limit` + 1 bytes, so that the reader can tell a file over its limit.
 */
async function readSmall(path: string, limit: number, cut = false): Promise<string | null> {
  try {
    const stat = await IOUtils.stat(path);
    if (stat.type !== "regular" || (!cut && stat.size > limit)) return null;
    const bytes = await IOUtils.read(path, { maxBytes: limit + 1 });
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/**
 * The MCP servers of a CLI's own configuration files (builtin-agent-cli-vibe D7), for one with
 * neither a flag that leaves them out nor a command that lists them: its `config.toml` and
 * `config.d/*.toml`, only read, never written. A file that is missing, too large or unreadable
 * adds no names, and the run goes on: the stream's check ends it if such a server runs.
 */
async function userServers(cli: CliInfo): Promise<string[]> {
  if (!cli.userServers) return [];
  const env: Record<string, string> = {};
  for (const name of ["VIBE_HOME"]) {
    if (Services.env.exists(name)) env[name] = Services.env.get(name);
  }
  const home = cli.userServers.home(env, Services.dirsvc.get("Home", Ci.nsIFile).path);
  if (!home) return [];
  const paths = [PathUtils.join(home, "config.toml")];
  const fragments = await IOUtils.getChildren(PathUtils.join(home, "config.d")).catch(() => []);
  paths.push(
    ...fragments
      .filter((f) => f.endsWith(".toml"))
      .sort()
      .slice(0, USER_CONFIG_FILES),
  );
  const names: Set<string> = new Set();
  for (const path of paths) {
    const text = await readSmall(path, USER_CONFIG_BYTES);
    if (text !== null) for (const name of cli.userServers.parse(text)) names.add(name);
  }
  return [...names];
}

/** Reads a pipe to its end, keeping its last `keep` characters. */
async function tail(pipe: SubprocessInputPipe, keep: number = CLI_STREAM_LIMITS.stderr) {
  let text = "";
  try {
    for (let s; (s = await pipe.readString());) text = (text + s).slice(-keep);
  } catch {
    // A closed pipe ends it.
  }
  return text;
}

/**
 * A short run of a CLI's program with fixed arguments from its CLIS entry (its version, its
 * MCP servers): no shell, no stdin, in `workdir`, the last `keep` characters of its output
 * kept, killed after `ms`: then `late`, with no output and no exit code. Null when it could not
 * start. Its callers pass only a path `inspect` passed.
 */
async function runFixed(
  path: string,
  args: readonly string[],
  { workdir, keep, ms = VERSION_MS }: { workdir: string; keep: number; ms?: number },
): Promise<{ stdout: string; stderr: string; exitCode: number | null; late?: true } | null> {
  let proc: ChildProcess;
  let timer: number | undefined;
  try {
    proc = await lazy.Subprocess.call({
      command: path,
      arguments: [...args],
      environment: await runEnvironment(),
      workdir,
      stderr: "pipe",
    });
    proc.stdin.close().catch(() => {});
    const err = tail(proc.stderr);
    const out = tail(proc.stdout, keep);
    const late = new Promise((resolve) => {
      timer = lazy.setTimeout(() => resolve(null), ms);
    });
    const done = await Promise.race([Promise.all([out, err, proc.wait()]), late]);
    if (!done) {
      endProcess(proc);
      return { stdout: "", stderr: "", exitCode: null, late: true };
    }
    const [stdout, stderr, { exitCode }] = done as [string, string, { exitCode: number }];
    return { stdout, stderr, exitCode };
  } catch {
    return null;
  } finally {
    lazy.clearTimeout(timer);
  }
}

/** The folder of Vimma's running binary (the kernel's record of it on Linux), or null. */
function binaryDir() {
  try {
    return PathUtils.parent(Services.dirsvc.get("XREExeF", Ci.nsIFile).path);
  } catch {
    return null;
  }
}

/**
 * `vimma-ctl` in `binDir`, else the pref's; checked as the CLI is (C4), but for the folders
 * above the one beside the binary: they hold Vimma's own binary, so a user who can swap one of
 * them can already change Vimma itself, and judging them would refuse every macOS install,
 * whose /Applications the admin group may write. Its own file is checked in full, and so is
 * every other folder and link on its path (`besideBinary`).
 */
async function findVimmaCtl(
  binDir: string | null = binaryDir(),
): Promise<{ path: string } | { problem: string }> {
  const candidates: { path: string; beside: boolean }[] = [];
  if (binDir) candidates.push({ path: PathUtils.join(binDir, "vimma-ctl"), beside: true });
  const pref = Services.prefs.getStringPref(VIMMA_CTL_PREF, "");
  if (pref) candidates.push({ path: pref, beside: false });
  for (const { path, beside } of candidates) {
    if (!(await IOUtils.exists(path))) continue;
    const bin = beside && binDir ? resolve(binDir) : null;
    const r = await inspect(path, { trusted: bin && { binDir: bin.real, dirs: bin.dirs } });
    if ("path" in r) return { path: r.path };
    return { problem: `vimma-ctl at ${path} is refused: ${r.problem}` };
  }
  return { problem: "vimma-ctl is not next to Vimma" };
}

/**
 * A run that failed with `error`, and the CLI's login command when the error says it is not
 * logged in (agent-chat-v2 Behaviour 12).
 */
function failed(cli: CliInfo, error: string) {
  const login = cliLoginHint(cli, error);
  return {
    outcome: "error" as const,
    error,
    messages: [],
    ...(login ? { login } : {}),
  };
}

export const AgentCli = {
  /**
   * `C`, a change of model and a deleted conversation drop its kept page reads (agent-chat-v2
   * Behaviour 25): text read for one model is not sent to another unasked (V16).
   * @param conn  the conversation's gate connection
   */
  forgetReads(conn: string) {
    kept.delete(conn);
  },

  findVimmaCtl,

  /**
   * Once per app (vimma.js): the leftovers of Gemini CLI runs that a crash or a kill ended
   * before their clean-up, once Gemini CLI is set up.
   */
  init() {
    if (this.initialised) return;
    this.initialised = true;
    if (!this.enabled || !Services.prefs.getStringPref(pathPref("gemini"), "")) return;
    // After the window's start, which it need not hold up.
    Services.tm.dispatchToMainThread(() => {
      this.sweepGemini().catch((e) =>
        console.error("vimma agent: Gemini CLI's records of past runs not removed", e?.name),
      );
    });
  },
  initialised: false,

  /**
   * Removes what Gemini CLI recorded of Vimma's runs whose folder is gone (C5): a run that is
   * still going, in this Vimma or another, has its folder.
   */
  async sweepGemini() {
    const bases = runBases();
    const gone: Set<string> = new Set();
    const root = geminiDir();
    if (!root) return;
    // Which run folders are gone, read before the synchronous predicate needs them.
    const seen: Set<string> = new Set();
    for (const kind of ["tmp", "history"]) {
      const children = await IOUtils.getChildren(PathUtils.join(root, kind)).catch(() => []);
      for (const child of children) {
        try {
          seen.add((await IOUtils.readUTF8(PathUtils.join(child, ".project_root"))).trim());
        } catch {
          // Not a project folder.
        }
      }
    }
    try {
      const data = JSON.parse(await IOUtils.readUTF8(PathUtils.join(root, "projects.json")));
      for (const path of Object.keys(data?.projects ?? {})) seen.add(path);
    } catch {
      // No registry, or one Gemini CLI would reset itself.
    }
    // Run folders a crash left (their run's clean-up never ran), with what they hold.
    const dead: string[] = [];
    for (const base of bases) {
      const children = await IOUtils.getChildren(base).catch(() => []);
      for (const dir of children) {
        if (geminiLeftover(dir, bases) && (await deadRun(dir))) {
          dead.push(dir);
          gone.add(dir);
        }
      }
    }
    for (const path of seen) {
      if (geminiLeftover(path, bases) && !(await IOUtils.exists(path))) gone.add(path);
    }
    // Asked again last: another Vimma may have made a run of that name since.
    for (const path of [...gone]) {
      if ((await IOUtils.exists(path)) && !dead.includes(path)) gone.delete(path);
    }
    if (gone.size) await cleanGemini((p) => gone.has(p));
    for (const dir of dead) await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
  },

  /** Test-only: run folders of this Vimma's that are going. */
  _liveRuns: liveRuns,

  /** Test-only: true or false stands in for macOS or not, null follows the platform. */
  get _macOS() {
    return macOverride;
  },
  set _macOS(value) {
    macOverride = value;
    loginPath = null;
  },

  get enabled() {
    return Services.prefs.getBoolPref(CLI_ENABLED_PREF, false);
  },

  /**
   * Setup's list (Behaviour 1): each supported CLI that a search of PATH finds, with its path
   * and the version it prints, or why its file may not run; `shim`, the dispatcher's name when
   * the path is a version manager's shim. Only while setup asks.
   */
  async find(): Promise<
    { cli: string; path: string; label: string; shim: string | null; problem: string | null }[]
  > {
    const out: {
      cli: string;
      path: string;
      label: string;
      shim: string | null;
      problem: string | null;
    }[] = [];
    if (!this.enabled) return out;
    for (const cli of Object.values(CLIS)) {
      // A copy of the CLI itself before a shim of it, PATH's order otherwise: a shim runs
      // correctly, but through one more program.
      const seen: { path: string; r: Awaited<ReturnType<typeof inspect>> }[] = [];
      for (const path of await onPath(cli.bin)) {
        const r = await inspect(path, { cli });
        seen.push({ path, r });
        if ("path" in r && !r.dispatcher) break;
      }
      const pick =
        seen.find((s) => "path" in s.r && !s.r.dispatcher) ??
        seen.find((s) => "path" in s.r) ??
        seen[0];
      if (!pick) continue;
      const { path, r } = pick;
      if ("problem" in r) {
        out.push({
          cli: cli.id,
          path,
          label: `${cli.bin} · ${path}`,
          shim: null,
          problem: r.problem,
        });
        continue;
      }
      const version = await this.version(path, cli.id);
      const shim = r.dispatcher ? shimText(cli, r.dispatcher, r.real) : "";
      out.push({
        cli: cli.id,
        path,
        label: versionText(cli, version?.stdout ?? "", path, shim, version?.late),
        shim: r.dispatcher,
        problem: null,
      });
    }
    return out;
  },

  /** What setup says when `find` lists nothing (Behaviour 1). */
  noneFound() {
    const names = Object.values(CLIS).map((c) => c.bin);
    return (
      `no agent CLI found on PATH (looked for ${names.join(", ")}); ` +
      "install one and log in to it first"
    );
  },

  /**
   * Setup's pick (Behaviour 2, C4): the path picked there, as PATH holds it with any link
   * kept, is the program a task of this CLI runs, kept in a pref and checked again at each run.
   * @param path  as `find` listed it
   */
  use(cli: string, path: string) {
    if (!this.enabled) throw new Error(`agent CLIs are turned off (${CLI_ENABLED_PREF})`);
    if (!Object.hasOwn(CLIS, cli)) throw new Error(`no supported CLI named ${cli}`);
    if (!PathUtils.isAbsolute(path)) throw new Error("the path is not absolute");
    Services.prefs.setStringPref(pathPref(cli), path);
  },

  /**
   * What the program prints as its version, `late` when it was killed for taking longer than
   * VERSION_MS, or null when it did not run: run with its fixed argument, no shell, in the
   * private run folder. Only a program that passes C4's checks, and only while agent CLIs are
   * on, whoever calls it.
   * @param id  its CLI, a key of CLIS: the first unless named
   */
  async version(
    path: string,
    id: string = CLI_IDS[0] ?? "",
  ): Promise<{ stdout: string; late: boolean } | null> {
    const cli = Object.hasOwn(CLIS, id) ? CLIS[id] : null;
    if (!this.enabled || !cli) return null;
    const r = await inspect(path, { cli });
    if ("problem" in r) return null;
    const ran = await runFixed(r.path, cli.versionArgs, { workdir: await runBase(), keep: 400 });
    return ran && { stdout: ran.stdout, late: !!ran.late };
  },

  /**
   * Whether a CLI provider could run now, for the model picker: its path pref is set and the
   * file passes C4's checks. Nothing is started to find out.
   */
  async availability(provider: AgentProviderConfig): Promise<"available" | "gone"> {
    if (!this.enabled) return "gone";
    const path = Services.prefs.getStringPref(pathPref(provider.cli ?? ""), "");
    if (!path || !Object.hasOwn(CLIS, provider.cli ?? "")) return "gone";
    return (await this.check(path, provider.cli)) === null ? "available" : "gone";
  },

  /**
   * Why the program at `path` may not run now, or null (C4).
   * @param id  its CLI, a key of CLIS: the first unless named
   */
  async check(path: string, id: string = CLI_IDS[0] ?? "") {
    const cli = Object.hasOwn(CLIS, id) ? CLIS[id] : null;
    const r = await inspect(path, { cli });
    return "problem" in r ? r.problem : null;
  },

  /**
   * One task of a conversation with a CLI provider (Behaviour 7-16). Resolves to the task's
   * handle, as the model loop's: `stop` (the ticket goes first, then SIGTERM, then SIGKILL
   * after 3 s), `steer` (a line on the CLI's input), and `done`.
   * @param o  `onCommandEnd`: one of the CLI's calls to the browser ended (agent-chat-v2 V3);
   *   `tools`: the profile its `vimma-ctl mcp` lists (agent-tools-core behaviour 9)
   */
  start(o: {
    provider: AgentProviderConfig;
    conn: string;
    state: AgentConn;
    text: string;
    tools?: ToolsProfile;
    messages: { role: string; text?: string }[];
    budget: Budget;
    onEvent: (e: RunEvent) => void;
    onCommandEnd?: () => void;
  }): { stop(): void; steer(text: string): void; done: Promise<TaskResult> } {
    const id = o.provider.cli ?? "";
    const cli = Object.hasOwn(CLIS, id) ? CLIS[id] : null;
    let proc: ChildProcess | null = null;
    let ticket = "";
    let stopped = false;
    let inputOpen = true;
    /** The task and the lines queued before it are written: a new line may go straight in. */
    let live = false;
    let exceeded: Exceeded | null = null;
    let failure: string | null = null;
    /** Lines waiting for the process to start. */
    const pending: string[] = [];

    const closeInput = () => {
      if (!inputOpen) return;
      inputOpen = false;
      proc?.stdin.close().catch(() => {});
    };
    /** The browser side first, so nothing the CLI does after this reaches it (C9). */
    const end = () => {
      if (ticket) lazy.VimmaControl.revokeTicket(ticket);
      closeInput();
      if (proc) endProcess(proc, KILL_GRACE_MS);
    };
    const overBudget = (e: Exceeded) => {
      exceeded ??= e;
      end();
    };

    const done = (async () => {
      if (!AgentCli.enabled) {
        return {
          outcome: "error",
          error: `agent CLIs are turned off (${CLI_ENABLED_PREF})`,
          messages: [],
        };
      }
      if (!cli)
        return { outcome: "error", error: "this provider names no supported CLI", messages: [] };
      const path = Services.prefs.getStringPref(pathPref(cli.id), "");
      if (!path) {
        return {
          outcome: "error",
          error: `${cli.id} is not set up: m in the window finds it`,
          messages: [],
        };
      }
      const checked = await inspect(path, { cli });
      if ("problem" in checked) {
        return { outcome: "error", error: refusedText(cli, path, checked.problem), messages: [] };
      }
      const ctl = await findVimmaCtl();
      if ("problem" in ctl) return { outcome: "error", error: ctl.problem, messages: [] };
      if (stopped) return { outcome: "stopped", by: "you", messages: [] };
      const dir = await IOUtils.createUniqueDirectory(await runBase(), "vimma-agent-cli", 0o700);
      let tick: number | null = null;
      let limit: number | null = null;
      liveRuns.add(dir);
      try {
        await IOUtils.setPermissions(dir, 0o700);
        // Whose run it is, so a start after a crash knows the folder for a leftover.
        await IOUtils.writeUTF8(PathUtils.join(dir, RUN_MARK), `${Services.appinfo.processID}\n`);
        // The servers of the CLI's own configuration, each then turned off by name (C7), asked
        // before any ticket exists.
        let others: string[] = [];
        if (cli.servers) {
          const listed = await runFixed(checked.path, cli.servers.args, {
            workdir: dir,
            keep: SERVERS_LIST_CHARS,
            ms: SERVERS_MS,
          });
          const parsed =
            listed?.exitCode === 0
              ? cli.servers.parse(listed.stdout)
              : { problem: exitText(cli, listed?.exitCode ?? null, listed?.stderr ?? "") };
          if (!Array.isArray(parsed)) {
            return {
              outcome: "error",
              error: `${cli.id} did not list its MCP servers: ${parsed.problem}`,
              messages: [],
            };
          }
          others = parsed;
        }
        if (cli.userServers) others = await userServers(cli);
        if (stopped) return { outcome: "stopped", by: "you", messages: [] };
        const issued = await lazy.VimmaControl.issueTicket({
          conn: o.conn,
          state: o.state,
          label: cli.id,
          onCommandEnd: o.onCommandEnd,
          onResult: (command, args, result) => {
            if (command !== "agent-read") return;
            try {
              keepRead(o.conn, args, result);
            } catch (e) {
              // Kept or not, the result still reaches the CLI.
              console.error("vimma agent: a page read was not kept", (e as Thrown)?.name);
            }
          },
          onCommand: () => {
            // A command while a checkpoint waits is work: its time counts (agent-chat-v2 V3).
            o.budget.waiting(false, Date.now());
            const e = o.budget.exceeded();
            if (e) {
              overBudget(e);
              return "the task reached its budget: stop here, and tell the user what is done";
            }
            o.budget.step();
            return null;
          },
        });
        ticket = issued.ticket;
        if (stopped) return { outcome: "stopped", by: "you", messages: [] };
        const config = cli.mcpConfig({
          vimmaCtl: ctl.path,
          ticket: issued.ticket,
          port: issued.port,
          others,
          tools: o.tools,
        });
        const file = config ? PathUtils.join(dir, ...cli.configFile.split("/")) : "";
        if (config) {
          await IOUtils.makeDirectory(PathUtils.parent(file) as string, {
            permissions: 0o700,
            ignoreExisting: true,
          });
          // 0600 before the ticket is written into it; the folder is 0700 already.
          await IOUtils.writeUTF8(file, "", { mode: "create" });
          await IOUtils.setPermissions(file, 0o600);
          const text = typeof config === "string" ? config : JSON.stringify(config);
          await IOUtils.writeUTF8(file, text, { mode: "overwrite" });
        }
        // Vimma's own files for the CLI to read in its folder (D8), 0600 as the configuration.
        for (const [name, text] of Object.entries(cli.runFiles({ tools: o.tools }))) {
          const path = PathUtils.join(dir, name);
          await IOUtils.writeUTF8(path, "", { mode: "create" });
          await IOUtils.setPermissions(path, 0o600);
          await IOUtils.writeUTF8(path, text, { mode: "overwrite" });
        }
        const run = {
          mcpConfig: file,
          vimmaCtl: ctl.path,
          dir,
          model: o.provider.model,
          others,
          tools: o.tools,
        };
        proc = await lazy.Subprocess.call({
          command: checked.path,
          arguments: cli.args(run),
          // A CLI whose server takes no file has the ticket in its own environment (C3); Vibe's
          // own settings the run turns off are set there too, over the user's VIBE_ variables.
          environment: cliRunEnvironment(cli, await runEnvironment(), {
            ticket: issued.ticket,
            port: issued.port,
            dir,
            others,
          }),
          workdir: dir,
          stderr: "pipe",
        });
        // From the start: a CLI that never reads its input must not hold the task past it. The
        // budget's minutes leave out a checkpoint's wait (agent-chat-v2 V3), so the timer
        // looks again when it fires and waits out what is left.
        const minutes = o.provider.maxMinutes ?? 30;
        const watchLimit = () => {
          const left = o.budget.cli ? o.budget.msLeft(Date.now()) : 0;
          // While a checkpoint waits the time left stands still: look again in a second at the
          // soonest, not at once, so the limit is at most a second late when the clock starts.
          const paused = !!o.budget.cli && o.budget.cli.waitingSince !== null;
          if (left > 0) limit = lazy.setTimeout(watchLimit, paused ? Math.max(left, 1000) : left);
          else overBudget(o.budget.exceeded() ?? { limit: "minutes", used: minutes, max: minutes });
        };
        limit = lazy.setTimeout(watchLimit, minutes * 60_000);
        tick = lazy.setInterval(() => o.onEvent({ type: "tick" }), TICK_MS);
        if (stopped) end();
        else {
          const reads = keptReads(o.conn);
          const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
          await proc.stdin.write(cli.input(taskPrompt(o.messages, o.text, cli.note, reads, nonce)));
          if (cli.live) {
            // Lines added meanwhile, in order, before a later one may go straight to the input.
            while (pending.length) await proc.stdin.write(pending.shift() as string);
            live = true;
          } else {
            // It reads its task to the input's end; a message added meanwhile waits for a run
            // of its own (Behaviour 10).
            closeInput();
          }
        }
        const stderr = tail(proc.stderr);
        const stream = cli.stream({ model: o.provider.model });
        let result: Extract<CliEvent, { type: "result" }> | null = null;
        let reply = "";
        /** Whether the CLI wrote anything on its output: without, it never started as the CLI. */
        let printed = false;
        let markFinished: () => void = () => {};
        /** A result left nothing queued: the CLI's work is done. */
        const finished = new Promise((resolve) => (markFinished = () => resolve(null)));
        const handle = (e: CliEvent) => {
          if (stopped && e.type !== "result") return;
          if (e.type === "own-tool-refused" && e.file) {
            // The refusal shows at once; its rule joins it once the file is known to be one.
            const { file, ...refusal } = e;
            o.onEvent({ ...refusal, allow: null });
            ruleFileHolds(file)
              .then((holds) => {
                if (holds) o.onEvent(refusal);
              })
              .catch((err) =>
                console.error("vimma agent: a refused tool's rule not named", err?.name),
              );
            return;
          }
          if (e.type === "fail") {
            failure ??= e.error;
            end();
            return;
          }
          if (e.type === "reply") reply = e.text;
          if (e.type === "usage") {
            // At each model call, not only at the turn's end, so max_tokens can stop a turn
            // that keeps calling (M59).
            o.budget.addUsage({
              input: e.input,
              output: e.output,
              cacheRead: e.cacheRead,
              estimated: false,
            });
            const over = o.budget.exceeded();
            if (over) {
              overBudget(over);
              return;
            }
          }
          if (e.type === "result") {
            result = e;
            if (e.rest) o.budget.addUsage({ ...e.rest, estimated: false });
            if (e.cost !== null) o.budget.reportCost(e.cost);
            // The run ends when nothing is queued: the CLI exits once its input closes.
            if (e.queued === 0) {
              closeInput();
              markFinished();
            }
            const over = o.budget.exceeded();
            if (over) overBudget(over);
          }
          o.onEvent(e);
        };
        const reading = (async () => {
          for (let s; (s = await proc.stdout.readString());) {
            printed = true;
            for (const e of stream.push(s)) handle(e);
          }
        })().catch(() => {});
        const exited = proc.wait();
        // The run is over when its output ends, the CLI exits, or its result left nothing
        // queued. Subprocess sees an exit only when a pipe the CLI held closes, so a child of
        // the CLI that kept one open would hide it; after a grace, endProcess reaps an exited CLI
        // (waitpid) and ends a live one, and the run, and its ticket, end with it.
        await Promise.race([reading, exited, finished]);
        const quit = await Promise.race([exited, delay(EXIT_GRACE_MS).then(() => null)]);
        // Noted before the signal, so its exit code is not read as another program's (V8).
        const lingered = !quit;
        if (lingered) {
          if (ticket) lazy.VimmaControl.revokeTicket(ticket);
          endProcess(proc, KILL_GRACE_MS);
        }
        const { exitCode } = await exited;
        if (ticket) lazy.VimmaControl.revokeTicket(ticket);
        await Promise.race([reading, delay(EXIT_GRACE_MS)]);
        proc.stdout.close().catch(() => {});
        proc.stderr.close().catch(() => {});
        for (const e of stream.end()) handle(e);
        // A CLI that writes its result to a file (Vibe's report, D3): read once it exited,
        // before its folder goes. A stop kills it first, so a stopped run has none.
        if (cli.report && stream.report) {
          const text = await readSmall(
            PathUtils.join(dir, ...cli.report.split("/")),
            CLI_STREAM_LIMITS.line,
            true,
          );
          for (const e of stream.report(text)) handle(e);
        }
        const errText = await Promise.race([stderr, delay(EXIT_GRACE_MS).then(() => "")]);
        const r = result as Extract<CliEvent, { type: "result" }> | null;
        if (exceeded) return { outcome: "budget", exceeded, messages: [] };
        if (stopped) return { outcome: "stopped", by: "you", messages: [] };
        if (failure) return failed(cli, failure);
        // A CLI that reported its result and only lingered did its task.
        if (r?.ok && (exitCode === 0 || lingered)) {
          return { outcome: "done", reply: reply || "", messages: [] };
        }
        if (lingered) return failed(cli, cliEndText(cli, { by: "lingered" }));
        return failed(
          cli,
          exitText(cli, exitCode, errText, r?.error ?? "", printed ? "" : checked.path),
        );
      } finally {
        lazy.clearTimeout(limit);
        lazy.clearInterval(tick);
        // M51: the run's end revokes its ticket.
        if (ticket) lazy.VimmaControl.revokeTicket(ticket);
        // What Gemini CLI recorded of this run: its project is the run's folder (C5).
        if (cli.sessions === "gemini-projects") {
          const real = resolve(dir)?.real ?? dir;
          await cleanGemini((p) => p === dir || p === real).catch((e) =>
            console.error("vimma agent: Gemini CLI's record of a run not removed", e?.name),
          );
        }
        await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true }).catch((e) =>
          console.error("vimma agent: a CLI's folder could not be removed", e?.name),
        );
        liveRuns.delete(dir);
      }
    })().catch((e) => {
      if (ticket) lazy.VimmaControl.revokeTicket(ticket);
      if (proc) endProcess(proc, KILL_GRACE_MS);
      // A stop while the task was being written closes the input under the write.
      if (stopped) return { outcome: "stopped" as const, by: "you", messages: [] };
      return {
        outcome: "error" as const,
        error: `${cli?.id ?? "the CLI"} could not run: ${e?.message ?? e}`,
        messages: [],
      };
    });

    return {
      stop() {
        stopped = true;
        end();
      },
      steer(text: string) {
        // Written at once once the run has its input; before that, queued for it. A CLI
        // without a live input takes none: the conversation holds the message for its next run.
        if (!cli?.live) return;
        const line = cli.input(text);
        if (!inputOpen) return;
        if (live) proc?.stdin.write(line).catch(() => {});
        else pending.push(line);
      },
      done: done as Promise<TaskResult>,
    };
  },
};
