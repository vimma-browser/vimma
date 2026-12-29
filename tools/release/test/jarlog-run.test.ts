import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "../../test/temp-dir.ts";
import { JARLOG_PREFS, jarlogRun } from "../jarlog-run.ts";

// docs/specs/release-pgo-lto.md, decisions 4 and 5 and behaviour 8: the jar log comes from one
// start of the packaged build, in a new profile, with MOZ_DISABLE_NONLOCAL_CONNECTIONS, which
// aborts the browser on a connection to a public address; the run waits until the first
// window has loaded Vimma's chrome and the browser has stopped reading, then quits it.

const SCRIPT = fileURLToPath(new URL("../jarlog-run.ts", import.meta.url));
const VIMMA_READ = "browser/omni.ja chrome/browser/content/browser/vimma/ui/status-bar.mjs";

/**
 * A stand-in for the packaged browser: records its arguments, environment and profile, writes
 * `lines` to MOZ_JAR_LOG_FILE, then waits; `onTerm` is what it does on SIGTERM.
 */
function fakeBrowser(
  dir: string,
  { lines = ["omni.ja modules/A.sys.mjs", VIMMA_READ], exit = "", onTerm = "exit 0" } = {},
) {
  const bin = join(dir, "vimma");
  const record = join(dir, "record");
  writeFileSync(
    bin,
    [
      "#!/bin/sh",
      `trap '${onTerm}' TERM`,
      `{ printf 'args=%s\\n' "$*"; env; } > "${record}"`,
      'profile=$3; [ -f "$profile/user.js" ] && cp "$profile/user.js" "' + record + '.user.js"',
      ...lines.map((l) => `printf '%s\\n' '${l}' >> "$MOZ_JAR_LOG_FILE"`),
      exit,
      "while :; do sleep 0.05; done",
    ].join("\n"),
  );
  chmodSync(bin, 0o755);
  return { bin, record };
}

const FAST = { quietMs: 300, pollMs: 50, graceMs: 1000, timeoutMs: 5000 };

describe("tools/release/jarlog-run.ts", () => {
  it("the jar log run sets MOZ_DISABLE_NONLOCAL_CONNECTIONS and a new profile", async () => {
    const dir = tempDir("vimma-jarlog-");
    const { bin, record } = fakeBrowser(dir);
    const log = join(dir, "jarlog", "en-US.log");
    const r = await jarlogRun({
      binary: bin,
      log,
      ...FAST,
      env: { PATH: process.env.PATH ?? "", DISPLAY: ":99", WAYLAND_DISPLAY: "wayland-1" },
    });
    const seen = readFileSync(record, "utf8");
    const env = new Map(
      seen
        .split("\n")
        .filter((l) => l.includes("="))
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    );
    expect(env.get("MOZ_DISABLE_NONLOCAL_CONNECTIONS")).toBe("1");
    expect(env.get("MOZ_JAR_LOG_FILE")).toBe(log);
    expect(env.get("DISPLAY")).toBe(":99");
    // X11 only: a WAYLAND_DISPLAY would open the window on a desktop instead of Xvfb.
    expect(env.has("WAYLAND_DISPLAY")).toBe(false);
    const args = env.get("args") ?? "";
    const m = /^--no-remote --profile (\S+)$/.exec(args);
    expect(m, args).not.toBeNull();
    const profile = m?.[1] ?? "";
    // A new profile, and a HOME of its own, both gone after the run.
    expect(env.get("HOME")).not.toBe(process.env.HOME);
    expect(existsSync(profile)).toBe(false);
    expect(existsSync(env.get("HOME") ?? "/")).toBe(false);
    const userJs = readFileSync(`${record}.user.js`, "utf8");
    for (const [name] of JARLOG_PREFS) expect(userJs).toContain(JSON.stringify(name));
    expect(userJs).toContain('user_pref("network.captive-portal-service.enabled", false);');
    expect(userJs).not.toContain("vimma.control.enabled");
    expect(r).toEqual({ lines: 2, archives: { "omni.ja": 1, "browser/omni.ja": 1 } });
    expect(readFileSync(log, "utf8")).toBe(`omni.ja modules/A.sys.mjs\n${VIMMA_READ}\n`);
  });

  it("starts from an empty log, since the browser appends to one that exists", async () => {
    const dir = tempDir("vimma-jarlog-");
    const { bin } = fakeBrowser(dir);
    const log = join(dir, "en-US.log");
    writeFileSync(log, "omni.ja stale/from/an/earlier/run\n");
    await jarlogRun({ binary: bin, log, ...FAST });
    expect(readFileSync(log, "utf8")).not.toContain("stale");
  });

  it("fails when the browser stops before its window loaded Vimma's chrome", async () => {
    const dir = tempDir("vimma-jarlog-");
    const { bin } = fakeBrowser(dir, { exit: "exit 3" });
    await expect(jarlogRun({ binary: bin, log: join(dir, "l.log"), ...FAST })).rejects.toThrow(
      /exited \(code 3\)/,
    );
  });

  it("fails when no read of Vimma's chrome arrives in time", async () => {
    const dir = tempDir("vimma-jarlog-");
    const { bin } = fakeBrowser(dir, { lines: ["omni.ja modules/A.sys.mjs"] });
    await expect(
      jarlogRun({ binary: bin, log: join(dir, "l.log"), ...FAST, timeoutMs: 1000 }),
    ).rejects.toThrow(/Vimma's chrome/);
  });

  it("kills a browser that does not quit on SIGTERM, and keeps its log", async () => {
    const dir = tempDir("vimma-jarlog-");
    const { bin } = fakeBrowser(dir, { onTerm: "" });
    const warnings: string[] = [];
    const r = await jarlogRun({
      binary: bin,
      log: join(dir, "l.log"),
      ...FAST,
      warn: (w) => warnings.push(w),
    });
    expect(r.lines).toBe(2);
    expect(warnings.join("\n")).toMatch(/SIGKILL/);
  });

  it("the command prints the log's counts", () => {
    const dir = tempDir("vimma-jarlog-");
    const { bin } = fakeBrowser(dir);
    const log = join(dir, "en-US.log");
    const r = spawnSync(
      process.execPath,
      [SCRIPT, "--binary", bin, "--log", log, "--quiet-ms", "300"],
      { encoding: "utf8", env: { PATH: process.env.PATH ?? "", TMPDIR: dir } },
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("jar log: 2 reads (omni.ja 1, browser/omni.ja 1)");
    // Only the log and the stand-in's own files are left in TMPDIR's directory.
    expect(readdirSync(dir).sort()).toEqual(["en-US.log", "record", "record.user.js", "vimma"]);
  });
});
