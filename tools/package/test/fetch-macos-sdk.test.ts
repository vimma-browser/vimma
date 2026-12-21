import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "../../test/temp-dir.ts";

// The macOS SDK for the cross build (spec macos-build; docs/security/14, B28). Firefox's own
// bootstrap fetches it once from Apple's CDN and fails the build on the first 403 or cut-off
// transfer, which Apple's CDN serves to GitHub's hosted runners for long stretches (#2511). The
// script fetches the same package, by the URL and SHA-512 in Firefox's verified source, in
// pieces that are each tried again, and unpacks it with Firefox's own unpack-sdk.py.
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const SCRIPT = join(repo, "tools/package/fetch-macos-sdk.sh");
const URL_ = "https://swcdn.apple.com/content/downloads/00/00/1-2-A_X/y/CLTools_macOSNMOS_SDK.pkg";
const PREFIX = "Library/Developer/CommandLineTools/SDKs/MacOSX27.2.sdk";

// Firefox 162's pin, a package Apple withdrew, and the package the script takes in its place.
const WITHDRAWN =
  "b070a3381fc960addbd3043e3871acf42be5373f34ead26f4f2b0e440707248a7da963a7b734e226d491f6feb8dea68ad090de514e090b05c888e427eb0d1e5f";
const REPLACEMENT = {
  url: "https://swcdn.apple.com/content/downloads/08/36/142-28105-A_F0FG4R1Z8A/izhlhjech0hbdntjjczgxtbxekul3hbw4l/CLTools_macOSNMOS_SDK.pkg",
  sha512:
    "7f35eb3f73b74a8ec729568a4df39e68d7d917da2be21c96c518308c7da9cf3cc10dc20160b00558462423a5040fcac66988b0457c05aaa101df700d45390998",
  prefix: "Library/Developer/CommandLineTools/SDKs/MacOSX27.3.sdk",
};

interface Engine {
  /** The fake Firefox source tree. */
  engine: string;
  /** The package the stub curl serves. */
  payload: Buffer;
  /** Its SHA-512, as macos-sdk.yml pins it. */
  sha512: string;
  /** Where the stubs log their calls. */
  log: string;
  /** The stub curl's replies, one per call: `403`, `ok`, `cut` or `junk`. */
  replies: string;
  /** A directory with the stub curl, put first on PATH. */
  bin: string;
}

/**
 * A fake engine/ with the two files the script reads (toolchain.configure's minimum SDK and the
 * macos-sdk.yml toolchain), a stub unpack-sdk.py, and a stub curl that serves `payload` as the
 * scenario in `replies` says.
 */
function fakeEngine(
  dir: string,
  opts: { url?: string; alias?: string; pin?: string; version?: string } = {},
): Engine {
  const engine = join(dir, "engine");
  const payload = randomBytes(4096);
  const sha512 = opts.pin ?? createHash("sha512").update(payload).digest("hex");
  const log = join(dir, "log");
  const replies = join(dir, "replies");
  const bin = join(dir, "bin");
  mkdirSync(join(engine, "build/moz.configure"), { recursive: true });
  mkdirSync(join(engine, "taskcluster/kinds/toolchain"), { recursive: true });
  mkdirSync(join(engine, "taskcluster/scripts/misc"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(dir, "payload"), payload);
  writeFileSync(
    join(engine, "build/moz.configure/toolchain.configure"),
    `    def mac_sdk_min_version():\n        return "${opts.version ?? "27.2"}"\n`,
  );
  writeFileSync(
    join(engine, "taskcluster/kinds/toolchain/macos-sdk.yml"),
    [
      "---",
      "macosx64-sdk-26.4:",
      "    run:",
      "        arguments:",
      "            - https://swcdn.apple.com/content/downloads/old/CLTools_macOSNMOS_SDK.pkg",
      `            - ${"0".repeat(128)}`,
      "            - Library/Developer/CommandLineTools/SDKs/MacOSX26.4.sdk",
      "        toolchain-alias:",
      "            - MacOSX26.4.sdk",
      "",
      "macosx64-sdk-27.2:",
      '    description: "macOS 27.2 SDK"',
      "    run:",
      "        arguments:",
      `            - ${opts.url ?? URL_}`,
      `            - ${sha512}`,
      `            - ${PREFIX}`,
      "        toolchain-artifact: project/gecko/mac-sdk/MacOSX27.2.sdk.tar.zst",
      "        toolchain-alias:",
      "            - macosx64-sdk",
      `            - ${opts.alias ?? "MacOSX27.2.sdk"}`,
      "",
    ].join("\n"),
  );
  // Firefox's script checks the SHA-512 again and unpacks; the stub records its arguments, checks
  // that the file URL holds the payload, and leaves an SDK with its settings file.
  writeFileSync(
    join(engine, "taskcluster/scripts/misc/unpack-sdk.py"),
    [
      "import hashlib, os, sys",
      "from urllib.request import urlopen",
      `open(${JSON.stringify(log)}, "a").write("unpack " + " ".join(sys.argv[1:]) + "\\n")`,
      "url, sha512, prefix, out = sys.argv[1:]",
      "assert hashlib.sha512(urlopen(url).read()).hexdigest() == sha512",
      "os.makedirs(out, exist_ok=True)",
      'open(os.path.join(out, "SDKSettings.json"), "w").write("{}")',
      "",
    ].join("\n"),
  );
  // Serves the byte range asked for. `ok` sends it whole (for the first, one-byte request also a
  // Content-Range header naming the size), `cut` half of it with curl's exit 18, `junk` zeros of
  // the right length, and `403` nothing with curl's exit 22 (--fail).
  writeFileSync(
    join(bin, "curl"),
    `#!/bin/sh
out= range= head=
for a in "$@"; do
  case "$prev" in --output) out=$a ;; --range) range=$a ;; --dump-header) head=$a ;; esac
  prev=$a
done
echo "curl $*" >> "${log}"
# Not sed -i, whose argument differs between GNU and macOS sed: the test runs on both.
reply=$(head -n 1 "${replies}"); tail -n +2 "${replies}" > "${replies}.next"; mv "${replies}.next" "${replies}"
from=\${range%-*} to=\${range#*-} len=$((to - from + 1))
piece() { tail -c +$((from + 1)) "${join(dir, "payload")}" | head -c "$1"; }
case "$reply" in
  403) echo "curl: (22) The requested URL returned error: 403" >&2; exit 22 ;;
  ok) [ -n "$head" ] && printf 'HTTP/1.1 206 Partial Content\\r\\nContent-Range: bytes 0-0/4096\\r\\n\\r\\n' > "$head"
    piece "$len" > "$out"; exit 0 ;;
  cut) piece $((len / 2)) > "$out"; exit 18 ;;
  junk) head -c "$len" /dev/zero > "$out"; exit 0 ;;
  *) echo "stub curl: no reply left" >&2; exit 7 ;;
esac
`,
  );
  chmodSync(join(bin, "curl"), 0o755);
  return { engine, payload, sha512, log, replies, bin };
}

function run(e: Engine, out: string, replies: string[], env: Record<string, string> = {}) {
  const mode = out.startsWith("--");
  writeFileSync(e.replies, replies.join("\n") + "\n");
  return spawnSync("sh", [SCRIPT, ...(mode ? [out, e.engine] : [e.engine, out])], {
    encoding: "utf8",
    env: {
      PATH: `${e.bin}:${process.env.PATH ?? ""}`,
      FETCH_MACOS_SDK_PAUSE: "0",
      FETCH_MACOS_SDK_CHUNK: "1024",
      ...env,
    },
  });
}

const calls = (e: Engine, cmd: string) =>
  (existsSync(e.log) ? readFileSync(e.log, "utf8") : "")
    .split("\n")
    .filter((l) => l.startsWith(`${cmd} `));

describe("fetch-macos-sdk.sh", () => {
  it("fetches Firefox's pinned SDK piece by piece past 403s and cut-off pieces, then unpacks it", () => {
    const dir = tempDir("vimma-macsdk-");
    const e = fakeEngine(dir);
    const out = join(dir, "sdk");
    // The size, then four pieces of 1024 bytes, each piece tried again until it comes whole.
    const r = run(e, out, ["403", "ok", "403", "ok", "cut", "ok", "ok", "403", "403", "ok"]);
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(out, "SDKSettings.json"))).toBe(true);
    const curls = calls(e, "curl");
    expect(curls.map((c) => /--range (\S+)/.exec(c)?.[1])).toEqual([
      "0-0",
      "0-0",
      "0-1023",
      "0-1023",
      "1024-2047",
      "1024-2047",
      "2048-3071",
      "3072-4095",
      "3072-4095",
      "3072-4095",
    ]);
    for (const c of curls) {
      // HTTPS only, no redirect, failing on an HTTP error, each try limited to 300 seconds.
      expect(c).toContain("--proto =https");
      expect(c).toContain("--fail");
      expect(c).toContain("--max-time 300");
      expect(c).not.toMatch(/--location|-L /);
      expect(c).toContain(URL_);
    }
    const [unpack] = calls(e, "unpack");
    expect(unpack).toMatch(new RegExp(`^unpack file:///\\S+ ${e.sha512} ${PREFIX} ${out}$`));
  });

  it("throws away pieces whose whole has the wrong SHA-512 and fetches them again", () => {
    const dir = tempDir("vimma-macsdk-");
    const e = fakeEngine(dir);
    const out = join(dir, "sdk");
    const r = run(e, out, ["ok", "junk", "ok", "ok", "ok", "ok", "ok", "ok", "ok"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/SHA-512/);
    expect(calls(e, "curl")).toHaveLength(9);
    expect(calls(e, "unpack")).toHaveLength(1);
  });

  it("stops at its deadline, unpacking nothing, so the job fails with its own message", () => {
    const dir = tempDir("vimma-macsdk-");
    const e = fakeEngine(dir);
    const out = join(dir, "sdk");
    const r = run(e, out, ["403", "403", "403", "ok", "ok", "ok", "ok", "ok"], {
      FETCH_MACOS_SDK_PAUSE: "1",
      FETCH_MACOS_SDK_DEADLINE: "1",
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/could not fetch/i);
    expect(calls(e, "curl").length).toBeLessThan(4);
    expect(calls(e, "unpack")).toEqual([]);
    expect(existsSync(out)).toBe(false);
  });

  it("refuses an SDK URL outside Apple's https://swcdn.apple.com/", () => {
    const dir = tempDir("vimma-macsdk-");
    const e = fakeEngine(dir, { url: "https://example.com/CLTools_macOSNMOS_SDK.pkg" });
    const r = run(e, join(dir, "sdk"), ["rest"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("swcdn.apple.com");
    expect(existsSync(e.log)).toBe(false);
  });

  it("refuses when no toolchain is the SDK Firefox's configure asks for", () => {
    const dir = tempDir("vimma-macsdk-");
    const e = fakeEngine(dir, { alias: "MacOSX27.1.sdk" });
    const r = run(e, join(dir, "sdk"), ["rest"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("MacOSX27.2.sdk");
    expect(existsSync(e.log)).toBe(false);
  });

  // Apple withdrew the package that Firefox 162 pins (#2511): the script takes our own pin of
  // Apple's current one, only while Firefox's pin is exactly the withdrawn package (B28).
  describe("in place of the package Apple withdrew", () => {
    it("fetches Apple's current package at our pinned URL and refuses any other bytes", () => {
      const dir = tempDir("vimma-macsdk-");
      const e = fakeEngine(dir, { pin: WITHDRAWN });
      const out = join(dir, "sdk");
      // The stub serves whole but random bytes, so the pinned SHA-512 is what refuses them.
      const r = run(e, out, ["ok", "ok", "ok", "ok", "ok"], {
        FETCH_MACOS_SDK_PAUSE: "1",
        FETCH_MACOS_SDK_DEADLINE: "0",
      });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain(`the file's SHA-512 is not ${REPLACEMENT.sha512}`);
      const curls = calls(e, "curl");
      expect(curls).toHaveLength(5);
      for (const c of curls) {
        expect(c.endsWith(` ${REPLACEMENT.url}`), c).toBe(true);
        expect(c).toContain("--proto =https");
        expect(c).not.toMatch(/--location|-L /);
      }
      expect(calls(e, "unpack")).toEqual([]);
      expect(existsSync(out)).toBe(false);
    });

    it("unpacks our pinned package by its own SHA-512 and path", () => {
      const dir = tempDir("vimma-macsdk-");
      const e = fakeEngine(dir, { pin: WITHDRAWN });
      const out = join(dir, "sdk");
      // The real package is not in the repository, so a stub hasher vouches for the random bytes.
      writeFileSync(join(e.bin, "sha512sum"), `#!/bin/sh\necho "${REPLACEMENT.sha512}  -"\n`);
      chmodSync(join(e.bin, "sha512sum"), 0o755);
      const unpack = join(e.engine, "taskcluster/scripts/misc/unpack-sdk.py");
      writeFileSync(unpack, readFileSync(unpack, "utf8").replace(/^assert .*$/m, ""));
      const r = run(e, out, ["ok", "ok", "ok", "ok", "ok"], { FETCH_MACOS_SDK_DEADLINE: "10" });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("MacOSX27.3.sdk unpacked into");
      expect(calls(e, "unpack")[0]).toMatch(
        new RegExp(`^unpack file:///\\S+ ${REPLACEMENT.sha512} ${REPLACEMENT.prefix} ${out}$`),
      );
    });

    it("names our pin, not Firefox's, in the cache key", () => {
      const e = fakeEngine(tempDir("vimma-macsdk-"), { pin: WITHDRAWN });
      const r = run(e, "--cache-key", ["rest"]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toBe(`macos-sdk-27.3-${REPLACEMENT.sha512}\n`);
      expect(existsSync(e.log)).toBe(false);
    });

    // A configure that asks for a newer SDK under the same hash is never given 27.3.
    it("leaves a pin that names another SDK as it is, and --check-override fails on it", () => {
      const opts = { pin: WITHDRAWN, version: "27.4", alias: "MacOSX27.4.sdk" };
      const key = run(fakeEngine(tempDir("vimma-macsdk-"), opts), "--cache-key", ["rest"]);
      expect(key.stdout).toBe(`macos-sdk-27.4-${WITHDRAWN}\n`);
      const check = run(fakeEngine(tempDir("vimma-macsdk-"), opts), "--check-override", ["rest"]);
      expect(check.status).toBe(1);
    });

    // e2e.yml runs this check on the verified source of the Firefox version under test, so the
    // pull request that bumps Firefox past the withdrawn package fails until the override goes.
    it("--check-override passes only while Firefox's pin is the withdrawn package", () => {
      const still = run(
        fakeEngine(tempDir("vimma-macsdk-"), { pin: WITHDRAWN }),
        "--check-override",
        ["rest"],
      );
      expect(still.status, still.stderr).toBe(0);
      const e = fakeEngine(tempDir("vimma-macsdk-"));
      const moved = run(e, "--check-override", ["rest"]);
      expect(moved.status).toBe(1);
      expect(moved.stderr).toMatch(/::error::.*Firefox now pins MacOSX27\.2\.sdk.*remove/i);
      expect(existsSync(e.log)).toBe(false);
    });
  });

  // The Actions cache only carries the package between macos.yml's runs: a cached file is used
  // only after the same pinned SHA-512 check as a download (B28).
  describe("with the Actions cache (FETCH_MACOS_SDK_CACHE)", () => {
    it("prints the cache key: the SDK version and the pinned SHA-512, fetching nothing", () => {
      const dir = tempDir("vimma-macsdk-");
      const e = fakeEngine(dir);
      const r = run(e, "--cache-key", ["rest"]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toBe(`macos-sdk-27.2-${e.sha512}\n`);
      expect(existsSync(e.log)).toBe(false);
    });

    it("uses a cached package with the pinned SHA-512 and does not ask Apple", () => {
      const dir = tempDir("vimma-macsdk-");
      const e = fakeEngine(dir);
      const cache = join(dir, "cache");
      mkdirSync(cache);
      writeFileSync(join(cache, "sdk.pkg"), e.payload);
      const out = join(dir, "sdk");
      const r = run(e, out, ["rest"], { FETCH_MACOS_SDK_CACHE: cache });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain(
        `MacOSX27.2.sdk from the Actions cache, SHA-512 ${e.sha512} as pinned; not fetched from Apple`,
      );
      expect(calls(e, "curl")).toEqual([]);
      const [unpack] = calls(e, "unpack");
      expect(unpack).toMatch(new RegExp(`^unpack file:///\\S+ ${e.sha512} ${PREFIX} ${out}$`));
      expect(existsSync(join(out, "SDKSettings.json"))).toBe(true);
    });

    it("ignores a cached package with another SHA-512, warns, and fetches from Apple", () => {
      const dir = tempDir("vimma-macsdk-");
      const e = fakeEngine(dir);
      const cache = join(dir, "cache");
      mkdirSync(cache);
      writeFileSync(join(cache, "sdk.pkg"), randomBytes(4096));
      const r = run(e, join(dir, "sdk"), ["ok", "ok", "ok", "ok", "ok"], {
        FETCH_MACOS_SDK_CACHE: cache,
      });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/^::warning::.*SHA-512 is not the pinned one.*gh cache delete/m);
      expect(calls(e, "curl")).toHaveLength(5);
      expect(r.stdout).not.toContain("from the Actions cache, SHA-512");
      expect(readFileSync(join(cache, "sdk.pkg"))).toEqual(e.payload);
    });

    it("replaces a restored link instead of writing through it", () => {
      const dir = tempDir("vimma-macsdk-");
      const e = fakeEngine(dir);
      const cache = join(dir, "cache");
      mkdirSync(cache);
      symlinkSync(join(dir, "elsewhere"), join(cache, "sdk.pkg"));
      const r = run(e, join(dir, "sdk"), ["ok", "ok", "ok", "ok", "ok"], {
        FETCH_MACOS_SDK_CACHE: cache,
      });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/^::warning::/m);
      expect(existsSync(join(dir, "elsewhere"))).toBe(false);
      expect(lstatSync(join(cache, "sdk.pkg")).isFile()).toBe(true);
      expect(readFileSync(join(cache, "sdk.pkg"))).toEqual(e.payload);
    });

    it("keeps a fetched package for the cache only once its SHA-512 is the pinned one", () => {
      const dir = tempDir("vimma-macsdk-");
      const e = fakeEngine(dir);
      const cache = join(dir, "cache");
      const r = run(e, join(dir, "sdk"), ["ok", "junk", "ok", "ok", "ok", "ok", "ok", "ok", "ok"], {
        FETCH_MACOS_SDK_CACHE: cache,
      });
      expect(r.status, r.stderr).toBe(0);
      expect(readFileSync(join(cache, "sdk.pkg"))).toEqual(e.payload);
    });

    it("keeps nothing for the cache when the fetch fails", () => {
      const dir = tempDir("vimma-macsdk-");
      const e = fakeEngine(dir);
      const cache = join(dir, "cache");
      const r = run(e, join(dir, "sdk"), ["403", "403", "403"], {
        FETCH_MACOS_SDK_CACHE: cache,
        FETCH_MACOS_SDK_PAUSE: "1",
        FETCH_MACOS_SDK_DEADLINE: "1",
      });
      expect(r.status).not.toBe(0);
      expect(existsSync(join(cache, "sdk.pkg"))).toBe(false);
    });
  });
});
