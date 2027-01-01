// docs/security/: rules about what Vimma's chrome code never does, checked over its source.
// Chrome code runs with full privileges, so these hold for every file, not one feature: a
// string that reaches the DOM as HTML, code built from text, a process started or an add-on
// installed would each turn a page title, a config value or a clipboard into an attack.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { isBrowserSource, sourceOf } from "../../sync-browser.ts";
import { isCoreModule } from "../../sync-core.ts";
import { tempDir } from "../../test/temp-dir.ts";
import { mcpServerArgs } from "../../../packages/vimma-core/src/agent/agent-cli.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
/**
 * A browser module's file by the path it is served at: its `.mts` source once it is TypeScript
 * (docs/specs/browser-typescript.md), so the rules below follow a module through its conversion.
 */
const src = (path: string) => sourceOf(ROOT, path);
/** The agent CLI runner, C2's third exception. */
const CLI = src("src/browser/base/content/vimma/agent/AgentCli.sys.mjs");

/**
 * Our chrome sources; core/ is a copy of packages/vimma-core/src (npm run sync-core), read at
 * its source, TypeScript modules included (#1246), and erased/ sync-browser's copy of the browser
 * modules written as .mts, read at their source too (docs/specs/browser-typescript.md).
 */
function sources(root = ROOT) {
  const chrome = join(root, "src/browser/base/content/vimma");
  const out: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!["core", "erased"].includes(relative(chrome, p))) walk(p);
      } else if (
        /\.html$/.test(e.name) ||
        isCoreModule(e.name) ||
        isBrowserSource(e.name) ||
        e.name.endsWith(".js")
      ) {
        out.push({ path: relative(root, p), text: readFileSync(p, "utf8") });
      }
    }
  };
  walk(chrome);
  walk(join(root, "packages/vimma-core/src"));
  return out;
}

/** "path:line: text" for every line of our sources that matches `re`. */
function hits(re: RegExp) {
  return sources().flatMap(({ path, text }) =>
    text
      .split("\n")
      .flatMap((line, i) => (re.test(line) ? [`${path}:${i + 1}: ${line.trim()}`] : [])),
  );
}

describe("chrome code", () => {
  test("sanity: the scan sees our sources", () => {
    const paths = sources().map((s) => s.path);
    expect(paths).toContain(src("src/browser/base/content/vimma/ui/picker.mjs"));
    expect(paths).toContain(src("src/browser/base/content/vimma/ctl/VimmaControl.sys.mjs"));
  });

  // #1246: a core module converted to TypeScript is still read, as its source with the types.
  test("sanity: the scan reads core's TypeScript modules, not declaration files", () => {
    const root = tempDir("vimma-chrome-source-");
    const files = [
      "src/browser/base/content/vimma/ui/a.mjs",
      "src/browser/base/content/vimma/core/b.mjs",
      "packages/vimma-core/src/keys/c.mjs",
      "packages/vimma-core/src/panes/d.ts",
      "packages/vimma-core/src/panes/e.d.ts",
    ];
    for (const f of files) {
      mkdirSync(join(root, dirname(f)), { recursive: true });
      writeFileSync(join(root, f), "export const x = 1;\n");
    }
    expect(
      sources(root)
        .map((s) => s.path)
        .sort(),
    ).toEqual([
      "packages/vimma-core/src/keys/c.mjs",
      "packages/vimma-core/src/panes/d.ts",
      "src/browser/base/content/vimma/ui/a.mjs",
    ]);
  });

  // docs/specs/browser-typescript.md, decision 10: a browser module written as .mts is read as
  // its source, with the types; sync-browser's erased copy of it is not read a second time.
  test("sanity: the scan reads a browser module's .mts source, not its erased copy", () => {
    const root = tempDir("vimma-chrome-source-mts-");
    const files = [
      "src/browser/base/content/vimma/start/a.mts",
      "src/browser/base/content/vimma/start/b.mjs",
      "src/browser/base/content/vimma/erased/start/a.mjs",
      "src/browser/base/content/vimma/start/c.d.mts",
    ];
    for (const f of files) {
      mkdirSync(join(root, dirname(f)), { recursive: true });
      writeFileSync(join(root, f), "export const x = 1;\n");
    }
    mkdirSync(join(root, "packages/vimma-core/src"), { recursive: true });
    expect(
      sources(root)
        .map((s) => s.path)
        .sort(),
    ).toEqual([
      "src/browser/base/content/vimma/start/a.mts",
      "src/browser/base/content/vimma/start/b.mjs",
    ]);
  });

  test("never parses strings as HTML: page titles, add-on and bookmark names stay text", () => {
    expect(
      hits(
        /\.(innerHTML|outerHTML)\s*[+]?=|insertAdjacentHTML|createContextualFragment|parseFromString|\.setHTML(Unsafe)?\(|document\.write/,
      ),
    ).toEqual([]);
  });

  test("never builds code from text: no eval, Function or sandbox evaluation", () => {
    expect(hits(/\beval\(|new Function\b|\bFunction\(|evalInSandbox|loadSubScript/)).toEqual([]);
  });

  // C2's one exception (docs/specs/vimma-mcp.md decisions 31 g, 43-45; security.md M13): an
  // agent download is scanned with the system's clamscan, or clamdscan when clamd can be used.
  // One file, one call, fixed program lists, arguments only from the three fixed builders with
  // the path after `--`, no shell, no PATH search, and no other way to reach Subprocess.
  test("never starts a process, but ClamAV, an AppImage's restart and an agent CLI", () => {
    const CLAM = src("src/browser/base/content/vimma/ctl/AgentDownloads.sys.mjs");
    const RESTART = src("src/browser/base/content/vimma/host/restart.mts");
    const all = hits(/Subprocess|nsIProcess|@mozilla\.org\/process\/|\.launch\(\)|\.reveal\(\)/);
    expect(
      all.filter(
        (h) =>
          !h.startsWith(`${CLAM}:`) && !h.startsWith(`${RESTART}:`) && !h.startsWith(`${CLI}:`),
      ),
    ).toEqual([]);
    // endProcess signals a process its caller started, through the process's worker, and asks
    // that worker for nothing but a kill.
    const end = readFileSync(
      join(ROOT, src("src/browser/base/content/vimma/services/end-process.mjs")),
      "utf8",
    );
    expect(end.match(/\bworker\s*\.\s*\w+\s*\(\s*[^,)]*/g)).toEqual(['worker.call("kill"']);
    expect(end).not.toMatch(/\bworker\s*\[/);
    // ChildProcess.kill leaves the worker's "Invalid process ID" uncaught (#1758): the scanners
    // and the agent CLIs are ended with endProcess only.
    for (const file of [CLAM, CLI]) {
      expect(readFileSync(join(ROOT, file), "utf8")).not.toMatch(/\.kill\(/);
    }
    const text = readFileSync(join(ROOT, CLAM), "utf8");
    // Every mention: the lazy getter's name and module, and one call.
    expect(text.match(/Subprocess\b/g)).toHaveLength(3);
    expect(text).toContain('  Subprocess: "resource://gre/modules/Subprocess.sys.mjs",');
    expect(text.match(/Subprocess\.call\(/g)).toHaveLength(1);
    expect(text).toMatch(
      /lazy\.Subprocess\.call\(\{\s*command: program,\s*arguments: args,\s*stderr: "pipe",?\s*\}\)/,
    );
    // runProgram is the call's only way in: each caller passes a found scanner and a builder's
    // fixed arguments.
    expect([...text.matchAll(/runProgram\((?:[^()]|\([^()]*\))*\)/g)].map((m) => m[0])).toEqual([
      "runProgram(\n  program: string,\n  args: string[],\n)",
      "runProgram(program, args)",
      "runProgram(clamd.path, clamdArguments(clamd.conf, path))",
      "runProgram(clam, clamArguments(path))",
    ]);
    expect(text.match(/definitionsProblem\((?:[^()]|\([^()]*\))*\)/g)).toEqual([
      "definitionsProblem(program: string, args: string[])",
      "definitionsProblem(clamd.path, clamVersionArguments(clamd.conf))",
      "definitionsProblem(clam, clamVersionArguments())",
    ]);
    expect(text).toContain(
      'const CLAM_PATHS = Object.freeze(["/usr/bin/clamscan", "/usr/local/bin/clamscan"]);',
    );
    expect(text).toContain(
      'const CLAMD_PATHS = Object.freeze(["/usr/bin/clamdscan", "/usr/local/bin/clamdscan"]);',
    );
    expect(text).toContain('const CLAMD_CONF = "/etc/clamav/clamd.conf";');
    // No PATH search, no aliasing, no bracket access, no shell.
    expect(text).not.toMatch(
      /pathSearch|Subprocess\s*\[|=\s*(lazy\.)?Subprocess\b|\}\s*=\s*lazy\b/,
    );
    expect(text).not.toMatch(/lazy\s*\[|nsIProcess|\/bin\/sh|"sh"|"-c"/);
    // clamArguments: fixed, with the path last, after `--`.
    const core = readFileSync(
      join(ROOT, "packages/vimma-core/src/agent/agent-downloads.ts"),
      "utf8",
    );
    expect(core).toMatch(/"--alert-exceeds-max=yes",\s*"--",\s*path,\s*\]/);
    expect(core).toContain(
      'return [`--config-file=${configFile}`, "--fdpass", "--no-summary", "--stdout", "--", path];',
    );
    expect(core).toContain(
      'return configFile ? [`--config-file=${configFile}`, "--version"] : ["--version"];',
    );
  });

  // C2's third exception (docs/specs/builtin-agent-cli.md C2, C4): an agent CLI the user picked
  // in setup, from its confirmed path only, with arguments from the fixed builders, the task on
  // stdin, and no shell. Two calls: the run, and `runFixed`'s short runs (`--version`, and the
  // MCP server list of a CLI whose servers are turned off by name); the PATH search only in
  // `find`.
  test("starts an agent CLI only from its checked path, with fixed arguments and no shell", () => {
    const text = readFileSync(join(ROOT, CLI), "utf8");
    // The run, runFixed, and on macOS the login shell that gives setup its PATH (C4). `tools`,
    // the profile (agent-tools-core behaviour 9), only picks `vimma-ctl mcp`'s fixed arguments.
    expect(text.match(/Subprocess\.call\(/g)).toHaveLength(3);
    expect(text).toMatch(
      /const run = \{\s*mcpConfig: file,\s*vimmaCtl: ctl\.path,\s*dir,\s*model: o\.provider\.model,\s*others,\s*tools: o\.tools,\s*\};\s*proc = await lazy\.Subprocess\.call\(\{\s*command: checked\.path,\s*arguments: cli\.args\(run\),\s*(\/\/[^\n]*\n\s*)*environment: cliRunEnvironment\(cli, await runEnvironment\(\), \{\s*ticket: issued\.ticket,\s*port: issued\.port,\s*dir,\s*others,\s*\}\),\s*workdir: dir,\s*stderr: "pipe",\s*\}\)/,
    );
    // `run.tools` picks one of two fixed argument lists, whatever it holds.
    for (const tools of ["core", "full", undefined, "--yolo", "core; x"] as const) {
      expect([["mcp"], ["mcp", "--tools", "core"]]).toContainEqual(
        mcpServerArgs(tools as "core" | "full" | undefined),
      );
    }
    expect(text).toMatch(
      /lazy\.Subprocess\.call\(\{\s*command: path,\s*arguments: \[\.\.\.args\],\s*environment: await runEnvironment\(\),\s*workdir,\s*stderr: "pipe",\s*\}\)/,
    );
    // The CLI's environment is Vimma's without the browser's variables; on macOS its PATH is
    // the one setup searched, nothing else of it changed.
    expect(text).toMatch(
      /async function runEnvironment\(\) \{\s*const env = cliEnvironment\(lazy\.Subprocess\.getEnvironment\(\)\);\s*if \(onMac\(\)\) env\.PATH = \(await searchPath\(\)\)\.join\(":"\);\s*return env;\s*\}/,
    );
    // The login shell (C4, Since changed): only on macOS, only when Vimma's PATH is launchd's,
    // once per session; `$SHELL` only once `inspect` passes it, with the core's fixed arguments
    // around a hex mark, Vimma's environment without the browser's variables, and no input.
    expect(text.match(/askLoginShell\(/g)).toHaveLength(2);
    expect(text).toMatch(
      /if \(!onMac\(\)\) return env\.split\(":"\);\s*const home = [^\n]*\n\s*if \(!launchdPath\(env\)\) return searchFolders\(\{ login: null, env, home \}\);\s*loginPath \?\?= askLoginShell\(\);/,
    );
    expect(text).toMatch(
      /const checked = await inspect\(shell\);\s*if \(!\("path" in checked\)\) return null;\s*const mark = Services\.uuid\s*\.generateUUID\(\)\s*\.toString\(\)\s*\.replace\(\/\[\^0-9a-f\]\/g, ""\);/,
    );
    expect(text).toMatch(
      /lazy\.Subprocess\.call\(\{\s*command: checked\.path,\s*arguments: loginPathArgs\(mark\),\s*environment: cliEnvironment\(lazy\.Subprocess\.getEnvironment\(\)\),\s*workdir: Services\.dirsvc\.get\("Home", Ci\.nsIFile\)\.path,\s*stderr: "pipe",\s*\}\);\s*proc\.stdin\.close\(\)/,
    );
    // runFixed's two callers: the version of a path inspect passed, and the server list of the
    // run's checked path, each with its CLIS entry's frozen arguments, before any ticket.
    expect(text.match(/runFixed\(/g)).toHaveLength(3);
    expect(text).toContain(
      "async function runFixed(\n  path: string,\n  args: readonly string[],\n" +
        "  { workdir, keep, ms = VERSION_MS }: { workdir: string; keep: number; ms?: number },\n" +
        "): Promise<{ stdout: string; stderr: string; exitCode: number | null; late?: true } | null> {",
    );
    expect(text).toContain(
      "const ran = await runFixed(r.path, cli.versionArgs, { workdir: await runBase(), keep: 400 });",
    );
    expect(text).toContain("const listed = await runFixed(checked.path, cli.servers.args, {");
    expect(text.indexOf("cli.servers.args")).toBeLessThan(text.indexOf("issueTicket("));
    // `version` runs only a path `inspect` passed, checked inside it whoever calls it, and only
    // while agent CLIs are on; the run only `checked`, inspect's result.
    expect(text).toMatch(
      /async version\(\s*path: string,\s*id: string = CLI_IDS\[0\] \?\? "",\s*\): Promise<\{ stdout: string; late: boolean \} \| null> \{\s*const cli = Object\.hasOwn\(CLIS, id\) \? CLIS\[id\] : null;\s*if \(!this\.enabled \|\| !cli\) return null;\s*const r = await inspect\(path, \{ cli \}\);\s*if \("problem" in r\) return null;/,
    );
    expect(text).toContain("const checked = await inspect(path, { cli });");
    // inspect gives back the path it was given, link kept, once that path and its target pass.
    expect(text).toContain("return { path, real, dispatcher };");
    expect(text).toContain("const version = await this.version(path, cli.id);");
    // The CLI is a CLIS entry, never a value of config.toml's (C2): its arguments, input and
    // version arguments come from that entry's fixed builders.
    expect(text).toMatch(
      /const id = o\.provider\.cli \?\? "";\s*const cli = Object\.hasOwn\(CLIS, id\) \? CLIS\[id\] : null;/,
    );
    // Every CLIS lookup is of its own keys: a plain bracket gives a value for `__proto__`,
    // `constructor` or `toString`.
    expect(text.match(/CLIS\[/g)).toHaveLength(3);
    expect(text.match(/Object\.hasOwn\(CLIS, id\) \? CLIS\[id\] : null;/g)).toHaveLength(3);
    // The PATH search is `onPath`'s, called by `find` alone; it lists files and runs nothing.
    expect(text).not.toMatch(/pathSearch\(/);
    expect(text.match(/onPath\(/g)).toEqual(["onPath(", "onPath("]);
    expect(text).toContain("for (const path of await onPath(cli.bin)) {");
    // No aliasing, no bracket access, no shell, and the task never an argument.
    expect(text).not.toMatch(/Subprocess\s*\[|=\s*(lazy\.)?Subprocess\b|\}\s*=\s*lazy\b/);
    expect(text).not.toMatch(/lazy\s*\[|nsIProcess|\/bin\/sh|"sh"|"-c"/);
    expect(text).toContain(
      "await proc.stdin.write(cli.input(taskPrompt(o.messages, o.text, cli.note, reads, nonce)));",
    );
    const core = readFileSync(join(ROOT, "packages/vimma-core/src/agent/agent-cli.ts"), "utf8");
    expect(core).toContain('versionArgs: Object.freeze(["--version"]),');
    expect(core).toContain(
      'if (!/^[0-9a-f]{16,64}$/.test(mark)) throw new Error("the mark is not hex");\n' +
        '  return ["-l", "-i", "-c", `echo ${mark}; /usr/bin/printenv PATH; echo ${mark}`];',
    );
    expect(core).toContain("args: (o: RunArgs) => claudeArguments(o),");
    expect(core).toContain("args: (o: RunArgs) => codexArguments(o),");
    expect(core).toContain('args: Object.freeze(["mcp", "list", "--json"]),');
    // Codex's task is on stdin (`-`), its ticket forwarded by name to vimma-ctl and set empty
    // for its own commands (C3).
    expect(core).toMatch(/\.\.\.\(model \? \["-m", model\] : \[\]\),\s*"-",\s*\];/);
    expect(core).toContain(
      '...TICKET_VARIABLES.flatMap((name) => ["-c", `shell_environment_policy.set.${name}=""`]),',
    );
    expect(core).toContain("input: (text: string) => userLine(text),");
    expect(core).toMatch(
      /"--permission-mode",\s*"dontAsk",\s*\.\.\.\(model \? \["--model", model\] : \[\]\),/,
    );
  });

  // C2's second exception (docs/specs/m6a-updater.md §5; security.md C2, UP10): an AppImage's
  // `:restart` starts /bin/sh with one fixed script that waits for Vimma to exit and then runs
  // `$APPIMAGE`. One call site, the program and arguments only from relaunchCommand, the pid and
  // the path as positional arguments that the script never reads as shell text.
  test("restarts an AppImage through one fixed script, with its path never shell text", () => {
    const RESTART = src("src/browser/base/content/vimma/host/restart.mts");
    const text = readFileSync(join(ROOT, RESTART), "utf8");
    expect(text).not.toMatch(/Subprocess|\.launch\(\)|\.reveal\(\)|\brun(Async)?\(|\brunwAsync\(/);
    expect(text.match(/@mozilla\.org\/process\/util;1/g)).toHaveLength(1);
    expect(text.match(/nsIProcess/g)).toHaveLength(1);
    expect(text.match(/\.runw\(/g)).toEqual([".runw("]);
    expect(text).toContain("proc.runw(false, args, args.length);");
    expect(text).toContain("proc.noShell = true;");
    // The process is the program relaunchCommand names, and nothing else.
    expect(text.match(/initWithPath\(/g)).toHaveLength(2);
    expect(text).toContain("  file.initWithPath(program);\n");
    expect(text).toContain("  proc.init(file);\n");
    // Started only from quit-application (the observer) and the automation-only test hook.
    expect(text.match(/\bstartRelaunch\(/g)).toHaveLength(3);
    expect(text).toContain("const observer = () => startRelaunch();");
    expect(text).toMatch(
      /if \(!inAutomation\(\)\) throw new Error\("test-only"\);\s*startRelaunch\(\);/,
    );
    // runDetached is reached only through `spawn`, whose one call is relaunchCommand's output.
    expect(text.match(/runDetached\b/g)).toHaveLength(3);
    expect(text.match(/\bspawn\(/g)).toEqual(["spawn("]);
    expect(text).toMatch(
      /const \{ program, args \} = relaunchCommand\(\{\s*pid: Services\.appinfo\.processID,\s*appImage: path,\s*\}\);\s*spawn\(program, args\);/,
    );
    const core = readFileSync(join(ROOT, "packages/vimma-core/src/updates/restart.ts"), "utf8");
    expect(core).toContain('program: "/bin/sh",');
    expect(core).toContain(
      'args: ["-c", RELAUNCH_SCRIPT, "vimma-restart", String(pid), appImage],',
    );
    // The script: quoted positional parameters only, no eval, and `$2` run with no arguments.
    const start = core.indexOf("export const RELAUNCH_SCRIPT");
    const script = core.slice(start, core.indexOf(";\n\n", start));
    expect(script).not.toMatch(/\beval\b|\$\{|\$[3-9@*]|\$\(\s*[a-z]|`/);
    expect(script).toContain(`'exec "$2"'`);
  });

  // js-ctypes reaches any native function. Its one use is a file's owner and mode (clamd's
  // socket, M13, and an agent CLI's path checks, M55), read with statx(2) on Linux and
  // lstat(2) on macOS, and one link's target, read with readlink(2) for those checks
  // (security.md C2): nothing else may load a library or declare a function. lstat's symbol is named in one table, by architecture, and
  // libSystem by its absolute path, since dyld searches the working directory for a bare name.
  test("never calls native code, but statx, lstat or readlink for a file's owner, mode or link", () => {
    const CLAM = src("src/browser/base/content/vimma/ctl/AgentDownloads.sys.mjs");
    const all = hits(/ctypes/);
    expect(all.filter((h) => !h.startsWith(`${CLAM}:`))).toEqual([]);
    const text = readFileSync(join(ROOT, CLAM), "utf8");
    expect(text.match(/ctypes\.open\([^)]*\)/g)).toEqual([
      'ctypes.open("libc.so.6")',
      'ctypes.open("/usr/lib/libSystem.B.dylib")',
      'ctypes.open(os === "Linux" ? "libc.so.6" : "/usr/lib/libSystem.B.dylib")',
    ]);
    expect(text.match(/\.declare\(\s*"?[\w$]*/g)).toEqual([
      '.declare(\n      "statx',
      ".declare(symbol",
      '.declare(\n      "readlink',
    ]);
    expect(text).toContain('const LSTAT = { aarch64: "lstat", x86_64: "lstat$INODE64" };');
    expect(text.match(/const symbol = [^;]*;/g)).toEqual([
      "const symbol = LSTAT[arch as keyof typeof LSTAT];",
    ]);
  });

  // security.md C2 and D4 (docs/specs/downloads.md decision 5): a download's file reaches the OS
  // only through Firefox's DownloadsCommon.openDownload and Download.showContainingDirectory,
  // from the downloads picker's ops, so Firefox's executable prompt and Vimma's agent rule
  // (AgentDownloads' launchDownload) are always on the way; no control, MCP or agent code can
  // reach those ops (D6).
  test("opens and reveals downloads only through Firefox's Download, from download-ops", () => {
    const OPS = src("src/browser/base/content/vimma/host/download-ops.mts");
    const AGENT = src("src/browser/base/content/vimma/ctl/AgentDownloads.sys.mjs");
    const TOOLBAR = src("src/browser/base/content/vimma/ui/toolbar.mjs");
    const all = hits(
      /\.launch\(|\.reveal\(|launchFile\(|gExternalProtocolService|openDownload\(|showDownloadedFile\(|showDirectory\(|launchDownload\(|loadFileIn\(|launchWithFile\(|showContainingDirectory\(/,
    );
    const at = (h: string) => h.replace(/:\d+:/, ":");
    expect(all.filter((h) => !h.startsWith(`${OPS}:`)).map(at)).toEqual([
      // The agent rule's override and its delegation to Firefox's own launchDownload (M12).
      `${AGENT}: launchDownload(download: FirefoxDownload, options: unknown) {`,
      `${AGENT}: return super.launchDownload(download, options);`,
      // The toolbar's own method, not nsIFile.reveal.
      `${TOOLBAR}: this.reveal(shown);`,
    ]);
    const text = readFileSync(join(ROOT, OPS), "utf8");
    expect(
      all.filter((h) => h.startsWith(`${OPS}:`)).map((h) => at(h).slice(OPS.length + 2)),
    ).toEqual([
      "await download.showContainingDirectory();",
      "lazy.DownloadsCommon.openDownload(d, options).catch(console.error);",
    ]);
    // Each runs from one place, which the picker's keys and `:downloadopen` / `:downloadshow`
    // share behind core downloadKey: one call each.
    expect(text.match(/openDownload\(/g)).toHaveLength(1);
    expect(text.match(/showContainingDirectory\(/g)).toHaveLength(1);
    const reach = sources().filter(
      ({ path, text: t }) => /\/vimma\/(ctl|agent)\//.test(path) && /download-ops/.test(t),
    );
    expect(reach.map((s) => s.path)).toEqual([]);
  });

  // docs/security/21-downloads-picker.md D9 (docs/specs/download-tab.md): `t` loads a download's
  // file into a tab from one place, openInTab, never hands it to the OS, shows it as a page only
  // when core's downloadTabView says so (a document that can run scripts shows as source), and
  // checks the agent workspace before the file is read and again before the tab opens.
  test("t loads a download's file into a tab only as core's view allows, outside the agent workspace", () => {
    const OPS = src("src/browser/base/content/vimma/host/download-ops.mts");
    const text = readFileSync(join(ROOT, OPS), "utf8");
    expect(text.match(/toFileURI\(|newFileURI\(|file:\/\//g)).toEqual(["toFileURI("]);
    expect(text.match(/openTrustedLinkIn\(/g)).toHaveLength(2);
    const body = /async function openInTab\([^]*?\n\}\n/.exec(text)?.[0] ?? "";
    expect(body).toContain("const url = PathUtils.toFileURI(r.path);");
    expect(body).toMatch(
      /const view = downloadTabView\(facts\);\s*if \(view\.kind === "refuse"\) return refuse\(view\.text\);/,
    );
    expect(body).toMatch(
      /win\.openTrustedLinkIn\(view\.kind === "source" \? `view-source:\$\{url\}` : url, "tab", \{/,
    );
    // Before the file is read, and again after the waits, right before the tab opens; a popup
    // window, whose tab would go to another window, is refused first.
    expect(body).toContain("if (!win.toolbar.visible) return refuse(");
    expect(body.match(/agentHere\(win, from\)/g)).toHaveLength(2);
    expect(text).toMatch(
      /return inAgentWorkspace\(win\) \|\| \(!!ucid && WorkspaceStore\.isAgentContainer\(ucid\)\);/,
    );
    expect(body.indexOf("selectedBrowser !== from || agentHere(win, from)")).toBeLessThan(
      body.indexOf("openTrustedLinkIn("),
    );
    // The key itself is refused for an agent download, as `o` is, by the core table.
    expect(body).toContain(
      'const again = downloadKey(r, "t", { allowOverride: allowOverride() });',
    );
  });

  // Only the setup page's summary installs, through Firefox's AMO path (security.md A1).
  // security.md M65: the setup's agents step is the one caller that may end `:mcp off`'s hold
  // besides `:mcp on`'s own yes; McpHost is imported by ctl/ and agent/ code too.
  test("ends :mcp off's hold from a consent only in the setup host", () => {
    const SETUP = src("src/browser/base/content/vimma/setup/SetupHost.sys.mjs");
    const MCP = src("src/browser/base/content/vimma/host/mcp-ops.mjs");
    const all = hits(/\b(consentFromSetup|consentRefusal|consentTicket)\b/);
    expect(all.filter((h) => !h.startsWith(`${SETUP}:`) && !h.startsWith(`${MCP}:`))).toEqual([]);
    const setup = readFileSync(join(ROOT, SETUP), "utf8");
    expect(setup.match(/McpHost\.consent\w+\(/g)).toEqual([
      "McpHost.consentTicket(",
      "McpHost.consentRefusal(",
      "McpHost.consentFromSetup(",
    ]);
    // In mcp-ops: the three definitions, and consentFromSetup's own re-check.
    const mcp = readFileSync(join(ROOT, MCP), "utf8");
    expect(mcp.match(/\b(consentFromSetup|consentRefusal|consentTicket)\(/g)).toEqual([
      "consentTicket(",
      "consentRefusal(",
      "consentFromSetup(",
      "consentRefusal(",
    ]);
  });

  // security.md C6 (docs/specs/tutor.md, decision 9 and "Security and privacy"): the tutorial
  // only observes. Its page and its host module import core, the theme and each other, and only
  // the host module reads the keymap's owner (ConfigHost.keymap), the host's state as the control
  // socket's read has it (VimmaHost.socketStatus and its change callback), the key list's two
  // flags (VimmaHost.keyList), the split the tutorial is in by ids (VimmaHost.splitOf), the
  // workspaces by name (VimmaHost.workspaceList), nothing else of the host's, the prefs and the
  // chrome window (to tell a private one, where its focus is and which tabs its tab line shows);
  // every import names its module as a plain literal, so this list sees it. They add no key
  // listener, notify no topic, and write only the progress prefs.
  test("the tutorial imports no host operation, listens for no key, writes only its progress", () => {
    const dir = join(ROOT, "src/browser/base/content/vimma/tutor");
    const files = readdirSync(dir).sort();
    expect(files).toEqual(["README.md", "Tutor.sys.mts", "tutor.html", "tutor.mts"]);
    const page = [
      "chrome://browser/content/vimma/core/setup-steps.mjs",
      "chrome://browser/content/vimma/core/tutor.mjs",
      "chrome://browser/content/vimma/tutor/Tutor.sys.mjs",
      "chrome://browser/content/vimma/tutor/tutor.mjs",
      "chrome://browser/content/vimma/ui/theme-host.mjs",
    ];
    const allowed: Record<string, string[]> = {
      "tutor.html": page,
      "tutor.mts": page,
      "Tutor.sys.mts": [
        "chrome://browser/content/vimma/core/keymap.mjs",
        "chrome://browser/content/vimma/core/tutor.mjs",
        "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
        "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
        "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
      ],
    };
    for (const file of files.filter((f) => f !== "README.md")) {
      const text = readFileSync(join(dir, file), "utf8");
      const own = allowed[file] ?? [];
      // Every way to load a module takes a plain double-quoted literal here.
      expect(text, `${file}: a module loaded by a computed name`).not.toMatch(
        /(?:importESModule|import)\(\s*[^"\s)]|import\s+'|from\s+'|defineESModuleGetters\([^,]*,\s*[^{\s]/,
      );
      const relativeImports = [...text.matchAll(/(?:from|import)\s+"(\.\.?\/[^"]+)"/g)].map(
        (m) => new URL(m[1] ?? "", "chrome://browser/content/vimma/tutor/").href,
      );
      const urls = [...text.matchAll(/"((?:chrome|resource|moz-src):\/\/[^"]+\.m?js)"/g)].map(
        (m) => m[1],
      );
      for (const url of [...relativeImports, ...urls]) {
        expect(own, `${file} imports ${url}`).toContain(url);
      }
      // Listeners only for what each file observes, each named as a literal: the page its own
      // scroll, history, selection and practice fields, the host module the window's focus and the tab
      // line's events, the one list it walks (`type`, held below to its literals).
      const events: Record<string, string[]> = {
        "tutor.mts": ['"scroll"', '"unload"', '"popstate"', '"input"', '"selectionchange"'],
        "Tutor.sys.mts": ['"unload"', '"focus"', "type"],
      };
      for (const m of text.matchAll(/addEventListener\(\s*([^,]*),/g)) {
        expect(events[file] ?? [], `${file} listens for ${m[1]}`).toContain(m[1]);
      }
      expect(text, `${file} adds no key handler`).not.toMatch(/onkey(down|up|press)/i);
      expect(text, `${file} runs no action`).not.toMatch(/_runAction|runAction|_runChain|dispatch/);
      expect(text, `${file} notifies no topic`).not.toMatch(/notifyObservers/);
      // Lesson 10 ticks on what the reader pastes into its field (spec behaviour 27).
      expect(text, `${file} neither reads nor writes the clipboard`).not.toMatch(
        /nsIClipboard|widget\/clipboard|nsITransferable|clipboardhelper|clipboardData|navigator\.clipboard|execCommand|goDoCommand|cmd_(paste|copy|cut)/i,
      );
      if (file !== "Tutor.sys.mts") {
        expect(text, `${file} reads no pref, config or chrome window`).not.toMatch(
          /Services\.prefs|ConfigHost|topChromeWindow|ownerGlobal|docShell|embedderElement/,
        );
      }
    }
    // The page reads its own selection in one place, lesson 9's check, which passes on only
    // which practice word it is on.
    const pageScript = readFileSync(join(dir, "tutor.mts"), "utf8");
    expect(pageScript.match(/getSelection\(/g)?.length, "the selection read in one place").toBe(1);
    expect(pageScript).toContain('observe({ kind: "selection", match, empty });');
    const host = readFileSync(join(dir, "Tutor.sys.mts"), "utf8");
    expect([...host.matchAll(/\bConfigHost\.(?!sys\b)(\w+)/g)].map((m) => m[1])).toEqual([
      "keymap",
    ]);
    expect(host.match(/topChromeWindow/g)?.length, "read in one place").toBe(1);
    // The module's code, its comments left out.
    const code = host.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    // Every VimmaHost but the import's is one of the six reads, so neither a bracketed member
    // nor the object passed on slips past.
    const hostUses = code.replace(/import \{ VimmaHost \} from "[^"]+";/, "");
    expect(
      [
        ...hostUses.matchAll(
          /\bVimmaHost\b(?!\.(?:socketStatus|onStateChange|keyList|splitOf|workspaceList|panels)\()/g,
        ),
      ].length,
      "the host's state is only read: VimmaHost.socketStatus(, .onStateChange(, .keyList(, " +
        ".splitOf(, .workspaceList( and .panels( only",
    ).toBe(0);
    // Lesson 11 reads the two panels as two flags, never their rows (spec decision 28).
    expect(code).toContain('return [{ kind: "panel", side, bookmarks }];');
    // The tab line's events it listens for, and only those: none carries what a page shows.
    expect(code).toContain(
      'const TAB_EVENTS = ["TabOpen", "TabClose", "TabSelect", "TabMove", "TabShow", "TabHide"];',
    );
    expect(code.match(/addEventListener\(\s*type\s*,/g)?.length, "only TAB_EVENTS is walked").toBe(
      1,
    );
    expect(code).toContain("for (const type of TAB_EVENTS) strip.addEventListener(type, look);");
    // Of the browser window the module reads only the focus, the selected tab's browser, and the
    // tabs its tab line shows (their browsers' ids, and whether the tutorial's is hidden), named
    // `top` (or `to` where it is bound).
    const reads = new Set(
      [...code.matchAll(/\b(?:top|to)\??\.([\w.?]+)/g)].map((m) => m[1]?.replace(/\?/g, "")),
    );
    for (const read of reads) {
      expect(
        [
          "document.activeElement",
          "gURLBar.focused",
          "gBrowser.selectedBrowser",
          "gBrowser.getTabForBrowser",
          "gBrowser.visibleTabs.map",
          "gBrowser.tabContainer",
          "addEventListener",
          "removeEventListener",
        ],
        `Tutor.sys.mts reads ${read} of the browser window`,
      ).toContain(read);
    }
    // The tabs are read through these names only, and of each only what names no page: whether
    // the tutorial's tab is hidden, a tab's browser, a browser's id, and the tab line's listeners.
    const aliasReads = new Set(
      [...code.matchAll(/\b(tab|t|b|strip)\??\.([\w.?]+)/g)].map(
        (m) => `${m[1]}.${m[2]?.replace(/\?/g, "")}`,
      ),
    );
    for (const read of aliasReads) {
      expect(
        [
          "tab.hidden",
          "t.linkedBrowser",
          "b.browserId",
          "strip.addEventListener",
          "strip.removeEventListener",
        ],
        `Tutor.sys.mts reads ${read}`,
      ).toContain(read);
    }
    expect(code, "Tutor.sys.mts reads no page's address, title or document").not.toMatch(
      /ownerGlobal|docShell|currentURI|documentURI|contentTitle|contentDocument|\.label\b|\.title\b/,
    );
    // VimmaHost.keyList hands over two flags, and the module passes on only those.
    expect(code).toContain("const { open, filtered } = VimmaHost.keyList(top);");
    expect(code).toContain('return [{ kind: "keylist", open, filtered }];');
    const vimmaHost = readFileSync(
      join(ROOT, "src/browser/base/content/vimma/host/VimmaHost.sys.mts"),
      "utf8",
    );
    expect(vimmaHost).toContain(
      "keyList(win: BrowserWindow): { open: boolean; filtered: boolean } {",
    );
    expect(vimmaHost).toContain("return { open: !!help?.isOpen, filtered: !!help?.filtered };");
    // VimmaHost.splitOf hands over browser ids, a preset's name, a flag and a direction, and
    // VimmaHost.workspaceList workspace ids, the shown one's name and a flag. Each is held whole,
    // signature and body, so that no field and no read is added to either without this test.
    const member = (name: string) => {
      const at = vimmaHost.indexOf(`\n  ${name}(`);
      expect(at, `VimmaHost.${name}`).toBeGreaterThan(-1);
      return vimmaHost.slice(at + 1, vimmaHost.indexOf("\n  },\n", at) + "\n  },".length);
    };
    expect(member("splitOf")).toBe(
      [
        "  splitOf(",
        "    win: BrowserWindow,",
        "    browser: MozBrowser,",
        "  ): {",
        "    shown: string[];",
        "    layout: string;",
        "    zoomed: boolean;",
        "    back: Direction | null;",
        '    newPane: "dwindle" | "manual";',
        "  } {",
        "    const view = PaneViews.get(win);",
        '    const newPane = view?.mode ?? "dwindle";',
        "    const panes = view?.panes;",
        "    const tab = win.gBrowser?.getTabForBrowser(browser);",
        "    const own =",
        "      panes && !view.hidden && tab?.linkedPanel ? paneOfTab(panes, tab.linkedPanel) : undefined;",
        '    if (!panes || !own) return { shown: [], layout: "", zoomed: false, back: null, newPane };',
        "    const shown = leaves(panes).flatMap((l) => {",
        "      const t = view.tabOf(l.tab);",
        "      return t?.linkedBrowser ? [String(t.linkedBrowser.browserId)] : [];",
        "    });",
        "    const back =",
        "      panes.focus === own",
        "        ? null",
        "        : (DIRECTIONS.find((d) => focusToward(panes, d).focus === own) ?? null);",
        '    return { shown, layout: panes.layout ?? "", zoomed: panes.zoom !== null, back, newPane };',
        "  },",
      ].join("\n"),
    );
    expect(member("workspaceList")).toBe(
      [
        "  workspaceList(win: BrowserWindow): {",
        "    ids: string[];",
        "    shown: { id: string; name: string } | null;",
        "    agent: string | null;",
        "    picker: boolean;",
        "  } | null {",
        "    const model = WindowWorkspaces.get(win)?.model;",
        "    if (!model) return null;",
        "    const active = model.workspaces.find((w) => w.id === model.active);",
        "    return {",
        "      ids: model.workspaces.map((w) => w.id),",
        "      shown: active ? { id: active.id, name: active.name } : null,",
        "      agent: WorkspaceStore.agent?.id ?? null,",
        "      picker: !!states.get(win)?.wsPicker.isOpen,",
        "    };",
        "  },",
      ].join("\n"),
    );
    for (const name of ["splitOf", "workspaceList"]) {
      expect(member(name), `${name} reads no page`).not.toMatch(
        /currentURI|URI\b|[tT]itle|label|contentDocument|contentPrincipal|documentURI/,
      );
    }
    expect(code).toContain("const { shown, layout, zoomed, back } = VimmaHost.splitOf(top, b);");
    expect(code).toContain("shown: VimmaHost.splitOf(top, browser).shown,");
    expect(code).toContain("const { ids, shown, agent, picker } = list;");
    expect(host, "Services.prefs is never kept under another name").not.toMatch(
      /=\s*Services\.prefs\b(?!\.)/,
    );
    const writes = [
      ...host.matchAll(
        /Services\.prefs\.(set\w+Pref|clearUserPref|lockPref|deleteBranch)\(\s*([\w."]+)/g,
      ),
    ];
    expect(writes.map((m) => `${m[1]}(${m[2]})`)).toEqual([
      "setStringPref(DONE_PREF)",
      "setBoolPref(OPENED_PREF)",
    ]);
  });

  test("installs an add-on only from the setup page", () => {
    const SETUP = src("src/browser/base/content/vimma/setup/SetupHost.sys.mjs");
    const all = hits(
      /getInstallForURL|getInstallForFile|installAddonFromWebpage|installAddonFromAOM|installTemporaryAddon|installBuiltinAddon|\.install\(\)/,
    );
    expect(all.filter((h) => !h.startsWith(`${SETUP}:`))).toEqual([]);
    const text = readFileSync(join(ROOT, SETUP), "utf8");
    expect(text.match(/getInstallForURL|installAddonFrom\w+/g)).toEqual([
      "getInstallForURL",
      "installAddonFromAOM",
    ]);
  });

  // security.md A4 and A5 (docs/specs/keyboard-logins.md decision 13): an extension's button or
  // command runs through one function, runAddonTarget, which makes the checks first; nothing else
  // calls Firefox's triggerAction or a command's onCommand, and only host/ reaches the function.
  test("runs an extension's button or command only through runAddonTarget, from host/", () => {
    const OPS = src("src/browser/base/content/vimma/host/addon-ops.mts");
    const KEYS = src("src/browser/base/content/vimma/host/firefox-keys.mts");
    const at = (h: string) => h.replace(/:\d+:/, ":");
    const SETUP = src("src/browser/base/content/vimma/setup/SetupHost.sys.mjs");
    const ACTORS = src("src/browser/base/content/vimma/actors/VimmaActors.sys.mjs");
    // The names, not only their calls: an alias, a destructuring or a .call would hold them too.
    // Every other way to an extension's commands (its shortcuts object, the "command" event it
    // emits) goes through the Extension object, so any reach of `extension` is listed; and the
    // toolbar button's node and the extensions' own keys are the ways in from the document.
    const calls = hits(
      /\b(triggerAction|browserActionFor|pageActionFor|sidebarActionFor)\b|\.extension\b|\bextension\s*[,}:]|\[\s*["'`]extension|\.shortcuts\b|-browser-action\b|ext-key(set)?-id|emit\(\s*["']command/,
    );
    // Comments name them too; the code's lines are what counts.
    const code = calls.filter((h) => !/^[^:]+:\d+: (\*|\/\/)/.test(h));
    expect(code.map(at)).toEqual([
      // The hints actor of an extension's frame (K18): a URL scheme in a match pattern, not the
      // Extension object.
      `${ACTORS}: matches: ["moz-extension://*/*"],`,
      // The add-on picker's list: a type name, not the Extension object.
      `${OPS}: AddonManager.getAddonsByTypes(["extension"]),`,
      `${OPS}: const action = win.gUnifiedExtensions?.browserActionFor(policy);`,
      // The popup of the button's press, looked up by its Extension to give it the keys once it
      // has loaded (A5): only this lookup leaves pressButton, and it runs nothing of the
      // extension.
      `${OPS}: const extension = policy.extension;`,
      `${OPS}: const popupOf = () => lazy.ViewPopup.for(extension, win);`,
      `${OPS}: action.triggerAction(win);`,
      `${OPS}: const shortcuts = policy?.extension?.shortcuts;`,
      `${OPS}: const shortcuts = policy.extension.shortcuts;`,
      // shift+p hands the Extension to ExtensionPermissions, as about:addons does.
      `${OPS}: const extension = globalThis.WebExtensionPolicy.getByID(id)?.extension;`,
      // Firefox's keys Vimma lets through: the extensions' own keysets are left out of them.
      `${KEYS}: ? [...this.win.document.querySelectorAll('keyset:not([id^="ext-keyset-id-"]) key')]`,
      `${SETUP}: const addons = await lazy.AddonManager.getAddonsByTypes(["extension"]);`,
    ]);
    // The one call of a command, behind the last check.
    expect(
      hits(/\.onCommand\(/)
        .filter((h) => !/^[^:]+:\d+: (\*|\/\/)/.test(h))
        .map(at),
    ).toEqual([`${OPS}: shortcuts.onCommand(plan.command);`]);
    const text = readFileSync(join(ROOT, OPS), "utf8");
    // The button's helper has one caller, runAddonTarget, after planAddonRun's checks and the
    // last look at the window, the tab and the extension.
    expect(text.match(/\bpressButton\(/g)).toHaveLength(2);
    expect(text.match(/\bstillTheSame\(/g)).toHaveLength(2);
    const run = text.slice(text.indexOf("export async function runAddonTarget("));
    const body = run.slice(0, run.indexOf("\n}\n"));
    expect(body.indexOf("planAddonRun(target, state")).toBeGreaterThan(
      body.indexOf("await listed("),
    );
    expect(body.indexOf("stillTheSame(")).toBeGreaterThan(
      body.indexOf("planAddonRun(target, state"),
    );
    expect(body.indexOf("pressButton(")).toBeGreaterThan(body.indexOf("stillTheSame("));
    expect(body.indexOf(".onCommand(")).toBeGreaterThan(body.indexOf("stillTheSame("));
    expect(body.indexOf("beforeRun();")).toBeGreaterThan(body.indexOf("stillTheSame("));
    // No await between the last check and the call.
    expect(body.slice(body.indexOf("stillTheSame(")).includes("await")).toBe(false);
    expect(body).toContain('if ("refuse" in plan) return plan.refuse;');
    // Only host/ names the functions that run something, and only host/ imports addon-ops at all.
    const running = /\b(runAddonTarget|runAddonKey|openAddonById|openAddonByName|runCommandRow)\b/;
    const reach = sources().filter(({ path, text: t }) => path !== OPS && running.test(t));
    expect(reach.map((r) => r.path).filter((p) => !p.includes("/vimma/host/"))).toEqual([]);
    const outside = sources().filter(
      ({ path, text: t }) => !path.includes("/vimma/host/") && /addon-ops\.mjs/.test(t),
    );
    expect(outside.map((o) => o.path)).toEqual([]);
  });

  // security.md P11: Firefox's primary password dialog, and the system login asked before it,
  // are opened only by the setup host.
  test("opens the primary password dialog only from the setup host", () => {
    const SETUP = src("src/browser/base/content/vimma/setup/SetupHost.sys.mjs");
    const all = hits(/changemp\.xhtml|ensureLoggedIn\(/);
    expect(all.filter((h) => !h.startsWith(`${SETUP}:`))).toEqual([]);
    expect(all.some((h) => h.includes("ensureLoggedIn("))).toBe(true);
  });

  // security.md P14: Vimma reads saved logins only for its own keys (the agent's and the APIs'
  // tokens, under their own origins); the login key counts a site's logins and never reads one.
  test("reads saved logins only for its own keys, never a site's", () => {
    const OWN = [
      src("src/browser/base/content/vimma/agent/AgentKeys.sys.mjs"),
      src("src/browser/base/content/vimma/services/ApiKeys.sys.mjs"),
    ];
    const code = hits(/searchLoginsAsync|getAllLogins|\.fillForm\(|decryptString/).filter(
      (h) => !/^[^:]+:\d+: (\*|\/\/)/.test(h),
    );
    expect(code.filter((h) => !OWN.some((own) => h.startsWith(`${own}:`)))).toEqual([]);
    expect(hits(/countLoginsAsync/).some((h) => /host\/login-ops\.m[jt]s:/.test(h))).toBe(true);
  });

  // security.md O11 and P9: Make default and the import wizard are asked for only by the setup
  // host, through Firefox's own shell service and dialog, and only the setup page and the
  // window script that registers it import the host.
  test("asks for Make default and the import wizard only from the setup host", () => {
    const SETUP = src("src/browser/base/content/vimma/setup/SetupHost.sys.mjs");
    const all = hits(/\.setDefaultBrowser\(|migration-dialog-window|showMigrationWizard\(/);
    expect(all.filter((h) => !h.startsWith(`${SETUP}:`))).toEqual([]);
    expect(all.map((h) => h.slice(h.indexOf(": ") + 2))).toEqual([
      'const WIZARD_URL = "chrome://browser/content/migration/migration-dialog-window.html";',
      // The step's `enter` (runAction), through the host's own method below.
      'if (id === "default_browser") return { result: await this.setDefaultBrowser() };',
      "await shell().setDefaultBrowser(false);",
    ]);
    // Every importer, by name: a new one anywhere (host/, actors/, ctl/, agent/) fails here and
    // needs a review of what it lets reach the setup host.
    const importers = sources().filter(
      ({ path, text }) => path !== SETUP && /SetupHost\.sys\.mjs/.test(text),
    );
    expect(importers.map((s) => s.path).sort()).toEqual([
      // The setup page's own script (about:vimma-setup).
      src("src/browser/base/content/vimma/setup/flow.mjs"),
      "src/browser/base/content/vimma/vimma.js",
    ]);
  });

  // security.md SP4, SP5: a site permission changes only through Firefox's SitePermissions, from
  // the picker's ops, and no control, MCP or agent code can reach those ops.
  test("changes a site permission only from the site permissions picker", () => {
    const OPS = src("src/browser/base/content/vimma/host/permission-ops.mts");
    // Every Services.perms writer, including the ...ForBrowser, ...Since and ...ByType forms.
    const writes = hits(
      /setForPrincipal|removeFromPrincipal\w*\(|addFromPrincipal\w*\(|addDefaultFromPrincipal\w*\(|perms\.(add|remove|set)\w*\(|removePermission\(|removeAll(Since|ExceptTypes)\w*\(|removeBy\w*\(|SitePermissions\.(setDefault|remove|clear)\w*/,
    );
    // The exceptions: agent tabs get browser-scoped WebRTC denies (security.md M10), and the
    // agent APIs' own request principal session-only denies of the local network permissions
    // (docs/specs/agent-apis.md decision 4), never an allow, each through this one call.
    const AGENT_PAGES = src("src/browser/base/content/vimma/ctl/AgentPages.sys.mjs");
    const API_NET = src("src/browser/base/content/vimma/services/api-net.mjs");
    expect(
      writes.filter((h) => !h.startsWith(`${OPS}:`)).map((h) => h.replace(/:\d+:/, ":")),
    ).toEqual([
      `${AGENT_PAGES}: services.perms.addFromPrincipalForBrowser(`,
      `${API_NET}: Services.perms.addFromPrincipal(`,
    ]);
    const apiNet = readFileSync(join(ROOT, API_NET), "utf8");
    expect(
      apiNet.match(/perms\.addFromPrincipal\(\s*principal,\s*type,\s*[\w.]+,\s*[\w.]+,?\s*\)/g),
    ).toEqual([
      "perms.addFromPrincipal(\n        principal,\n        type,\n        Services.perms.DENY_ACTION,\n        Services.perms.EXPIRE_SESSION,\n      )",
    ]);
    expect(apiNet).toContain('const LNA_PERMISSIONS = ["loopback-network", "local-network"];');
    expect(apiNet).toContain('export const REQUEST_ORIGIN = "https://agent-api.vimma.invalid";');
    const agentPages = readFileSync(join(ROOT, AGENT_PAGES), "utf8");
    expect(
      agentPages.match(/perms\.addFromPrincipalForBrowser\(\s*principal,\s*type,\s*[\w.]+,/g),
    ).toEqual([
      "perms.addFromPrincipalForBrowser(\n      principal,\n      type,\n      services.perms.DENY_ACTION,",
    ]);
    const text = readFileSync(join(ROOT, OPS), "utf8");
    expect(text.match(/SitePermissions\.(setForPrincipal|removeFromPrincipal)/g)).toEqual([
      "SitePermissions.setForPrincipal",
      "SitePermissions.removeFromPrincipal",
    ]);
    // The one write past SitePermissions: a pop-up block, which it would drop as the default.
    expect(text.match(/[\w.]+\.addFromPrincipal\([^)]*\)/g)).toEqual([
      'services.perms.addFromPrincipal(principal, "popup", services.perms.DENY_ACTION)',
    ]);
    // The pop-up blocked bar and `:popups` (docs/specs/popup-blocked.md) change the same pop-up
    // permission through the picker's own writer, so a block from either is the same block.
    const popupOps = readFileSync(
      join(ROOT, src("src/browser/base/content/vimma/host/popup-ops.mjs")),
      "utf8",
    );
    expect(popupOps).toMatch(
      /import \{[^}]*\bsetSitePopups\b[^}]*\} from "\.\/permission-ops\.mjs"/,
    );
    const reach = sources().filter(
      ({ path, text: t }) =>
        /\/vimma\/(ctl|agent)\//.test(path) && /permission-ops|popup-ops/.test(t),
    );
    expect(reach.map((s) => s.path)).toEqual([]);
  });
});
