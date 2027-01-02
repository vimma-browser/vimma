import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { tempDir } from "../../test/temp-dir.ts";
import {
  buildconfigProblem,
  orderProblem,
  readJarLog,
  readMember,
  zipMembers,
} from "../pgo-checks.ts";

// docs/specs/release-pgo-lto.md, behaviours 1 and 2: an optimised package lists both options on
// about:buildconfig, and each omni.ja starts with the members a start of the same build read, in
// the order it read them.

const SCRIPT = fileURLToPath(new URL("../pgo-checks.ts", import.meta.url));

/**
 * A zip archive of `files`, in this order, laid out as mozpack's JarWriter writes it: the plain
 * layout, or Gecko's optimised one (the preload size, the central directory and its end first,
 * then the members, then the end again).
 */
function zip(files: [string, string][], { optimized = false, deflate = false } = {}) {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  const entries = files.map(([name, text]) => {
    const raw = Buffer.from(text);
    const data = deflate ? deflateRawSync(raw) : raw;
    return { name: Buffer.from(name), raw, data, method: deflate ? 8 : 0 };
  });
  const cdSize = entries.reduce((n, e) => n + 46 + e.name.length, 0);
  const base = optimized ? 4 + cdSize + 22 : 0;
  let offset = 0;
  for (const e of entries) {
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(e.method, 8);
    local.writeUInt32LE(e.data.length, 18);
    local.writeUInt32LE(e.raw.length, 22);
    local.writeUInt16LE(e.name.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(e.method, 10);
    cd.writeUInt32LE(e.data.length, 20);
    cd.writeUInt32LE(e.raw.length, 24);
    cd.writeUInt16LE(e.name.length, 28);
    cd.writeUInt32LE(base + offset, 42);
    central.push(cd, e.name);
    locals.push(local, e.name, e.data);
    offset += 30 + e.name.length + e.data.length;
  }
  const end = (cdOffset: number) => {
    const b = Buffer.alloc(22);
    b.writeUInt32LE(0x06054b50, 0);
    b.writeUInt16LE(entries.length, 8);
    b.writeUInt16LE(entries.length, 10);
    b.writeUInt32LE(cdSize, 12);
    b.writeUInt32LE(cdOffset, 16);
    return b;
  };
  if (!optimized) return Buffer.concat([...locals, ...central, end(offset)]);
  const preload = Buffer.alloc(4);
  preload.writeUInt32LE(base + offset, 0);
  return Buffer.concat([preload, ...central, end(4), ...locals, end(4)]);
}

const LOG = [
  "omni.ja modules/Startup.sys.mjs",
  "browser/omni.ja chrome/browser/content/browser/vimma/ui/status-bar.mjs",
  "omni.ja chrome/toolkit/content/global/xul.css",
  "omni.ja modules/Startup.sys.mjs",
  "browser/omni.ja chrome/browser/content/browser/browser.xhtml",
  "omni.ja modules/NotInThisArchive.sys.mjs",
  "",
].join("\n");

describe("tools/release/pgo-checks.ts", () => {
  it("reads the jar log as mozpack's JarLog does: each member's first read, per archive", () => {
    expect(readJarLog(LOG)).toEqual(
      new Map([
        [
          "omni.ja",
          [
            "modules/Startup.sys.mjs",
            "chrome/toolkit/content/global/xul.css",
            "modules/NotInThisArchive.sys.mjs",
          ],
        ],
        [
          "browser/omni.ja",
          [
            "chrome/browser/content/browser/vimma/ui/status-bar.mjs",
            "chrome/browser/content/browser/browser.xhtml",
          ],
        ],
      ]),
    );
    expect(() => readJarLog("omni.ja\n")).toThrow(/jar log line/);
  });

  it("lists an archive's members in the order they are stored, in both layouts", () => {
    for (const optimized of [false, true]) {
      const names = zipMembers(
        zip(
          [
            ["b", "2"],
            ["a", "1"],
            ["c", "3"],
          ],
          { optimized },
        ),
      );
      expect(names, String(optimized)).toEqual(["b", "a", "c"]);
    }
    expect(() => zipMembers(Buffer.from("not a zip"))).toThrow(/zip/);
  });

  it("omni.ja starting with the logged members passes", () => {
    const logged = readJarLog(LOG).get("omni.ja") ?? [];
    const members = zipMembers(
      zip(
        [
          ["modules/Startup.sys.mjs", ""],
          ["chrome/toolkit/content/global/xul.css", ""],
          ["modules/Other.sys.mjs", ""],
        ],
        { optimized: true },
      ),
    );
    expect(orderProblem(members, logged)).toBeNull();
  });

  it("an archive in build order fails", () => {
    const logged = readJarLog(LOG).get("omni.ja") ?? [];
    const build = zipMembers(
      zip([
        ["chrome/toolkit/content/global/xul.css", ""],
        ["modules/Other.sys.mjs", ""],
        ["modules/Startup.sys.mjs", ""],
      ]),
    );
    expect(orderProblem(build, logged)).toMatch(/member 1 is 'chrome\/toolkit/);
    // A log that names nothing in the archive proves nothing.
    expect(orderProblem(build, ["modules/Gone.sys.mjs"])).toMatch(/names none/);
  });

  it("reads a stored or deflated member", () => {
    for (const deflate of [false, true]) {
      const buf = zip(
        [
          ["a.txt", "hello"],
          ["b.txt", "world"],
        ],
        { optimized: true, deflate },
      );
      expect(readMember(buf, "b.txt").toString()).toBe("world");
      expect(() => readMember(buf, "c.txt")).toThrow(/c\.txt/);
    }
  });

  it("about:buildconfig must list both options, or neither for a build without VIMMA_PGO", () => {
    const page = (options: string) =>
      `<h2>Build platform</h2><p>--enable-lto=cross in CFLAGS</p>` +
      `<h2>Configure options</h2>\n      <p>${options}</p>\n`;
    const both =
      "--enable-bootstrap --enable-profile-use=cross --enable-lto=cross --with-pgo-profile-path=/t/merged.profdata";
    expect(buildconfigProblem(page(both), "use")).toBeNull();
    expect(
      buildconfigProblem(page("--enable-bootstrap --enable-profile-use=cross"), "use"),
    ).toMatch(/--enable-lto=cross/);
    // Only the configure options count, not the same words elsewhere on the page.
    expect(buildconfigProblem(page("--enable-bootstrap"), "use")).toMatch(/--enable-profile-use/);
    expect(buildconfigProblem(page("--enable-bootstrap"), "off")).toBeNull();
    expect(buildconfigProblem(page(both), "off")).toMatch(/lists/);
    expect(buildconfigProblem("<p>nothing</p>", "off")).toMatch(/Configure options/);
  });

  it("the command checks a package's two archives against the jar log", () => {
    const dir = tempDir("vimma-pgo-checks-");
    const app = join(dir, "vimma");
    mkdirSync(join(app, "browser"), { recursive: true });
    const log = join(dir, "en-US.log");
    writeFileSync(log, LOG);
    const omni = (order: [string, string][]) =>
      writeFileSync(join(app, "omni.ja"), zip(order, { optimized: true }));
    writeFileSync(
      join(app, "browser/omni.ja"),
      zip(
        [
          ["chrome/browser/content/browser/vimma/ui/status-bar.mjs", ""],
          ["chrome/browser/content/browser/browser.xhtml", ""],
        ],
        { optimized: true },
      ),
    );
    const run = () =>
      spawnSync(process.execPath, [SCRIPT, "jar-order", "--log", log, "--dir", app], {
        encoding: "utf8",
      });
    omni([
      ["modules/Startup.sys.mjs", ""],
      ["chrome/toolkit/content/global/xul.css", ""],
    ]);
    const good = run();
    expect(good.stderr).toBe("");
    expect(good.status).toBe(0);
    expect(good.stdout).toMatch(/omni\.ja: the first 2 of 2 members/);
    omni([
      ["chrome/toolkit/content/global/xul.css", ""],
      ["modules/Startup.sys.mjs", ""],
    ]);
    const bad = run();
    expect(bad.status).toBe(1);
    expect(bad.stdout + bad.stderr).toMatch(/::error::omni\.ja/);
  });
});
