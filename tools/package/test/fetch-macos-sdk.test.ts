import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "../../test/temp-dir.ts";

// The macOS SDK for the cross build (spec macos-build; docs/security/14, B27). Firefox's own
// bootstrap fetches it once from Apple's CDN and fails the build on the first 403 or cut-off
// transfer, which Apple's CDN serves to GitHub's hosted runners for long stretches (#2511). The
// script fetches the same package, by the URL and SHA-512 in Firefox's verified source, with
// retries, each from the start, and unpacks it with Firefox's own unpack-sdk.py.
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const SCRIPT = join(repo, "tools/package/fetch-macos-sdk.sh");
const URL_ = "https://swcdn.apple.com/content/downloads/00/00/1-2-A_X/y/CLTools_macOSNMOS_SDK.pkg";
const PREFIX = "Library/Developer/CommandLineTools/SDKs/MacOSX27.2.sdk";

interface Engine {
  /** The fake Firefox source tree. */
  engine: string;
  /** The package the stub curl serves. */
  payload: Buffer;
  /** Its SHA-512, as macos-sdk.yml pins it. */
  sha512: string;
  /** Where the stubs log their calls. */
  log: string;
  /** The stub curl's replies, one per call: `403`, `part:<bytes>`, `rest` or `junk`. */
  replies: string;
  /** A directory with the stub curl, put first on PATH. */
  bin: string;
}

/**
 * A fake engine/ with the two files the script reads (toolchain.configure's minimum SDK and the
 * macos-sdk.yml toolchain), a stub unpack-sdk.py, and a stub curl that serves `payload` as the
 * scenario in `replies` says.
 */
function fakeEngine(dir: string, opts: { url?: string; alias?: string } = {}): Engine {
  const engine = join(dir, "engine");
  const payload = randomBytes(4096);
  const sha512 = createHash("sha512").update(payload).digest("hex");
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
    '    def mac_sdk_min_version():\n        return "27.2"\n',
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
  writeFileSync(
    join(bin, "curl"),
    `#!/bin/sh
out=
for a in "$@"; do [ "$prev" = --output ] && out=$a; prev=$a; done
have=0; [ -f "$out" ] && have=$(wc -c < "$out")
echo "curl have=$have $*" >> "${log}"
# Not sed -i, whose argument differs between GNU and macOS sed: the test runs on both.
reply=$(head -n 1 "${replies}"); tail -n +2 "${replies}" > "${replies}.next"; mv "${replies}.next" "${replies}"
case "$reply" in
  403) echo "curl: (22) The requested URL returned error: 403" >&2; exit 22 ;;
  part:*) n=\${reply#part:}
    tail -c +$((have + 1)) "${join(dir, "payload")}" | head -c $((n - have)) >> "$out"; exit 18 ;;
  rest) tail -c +$((have + 1)) "${join(dir, "payload")}" >> "$out"; exit 0 ;;
  junk) head -c 4096 /dev/zero > "$out"; exit 0 ;;
  *) echo "stub curl: no reply left" >&2; exit 7 ;;
esac
`,
  );
  chmodSync(join(bin, "curl"), 0o755);
  return { engine, payload, sha512, log, replies, bin };
}

function run(e: Engine, out: string, replies: string[], env: Record<string, string> = {}) {
  writeFileSync(e.replies, replies.join("\n") + "\n");
  return spawnSync("sh", [SCRIPT, e.engine, out], {
    encoding: "utf8",
    env: {
      PATH: `${e.bin}:${process.env.PATH ?? ""}`,
      FETCH_MACOS_SDK_DELAYS: "0 0 0 0 0 0",
      ...env,
    },
  });
}

const calls = (e: Engine, cmd: string) =>
  (existsSync(e.log) ? readFileSync(e.log, "utf8") : "")
    .split("\n")
    .filter((l) => l.startsWith(`${cmd} `));

describe("fetch-macos-sdk.sh", () => {
  it("fetches Firefox's pinned SDK past 403s and cut-off transfers, then unpacks it", () => {
    const dir = tempDir("vimma-macsdk-");
    const e = fakeEngine(dir);
    const out = join(dir, "sdk");
    const r = run(e, out, ["403", "part:1000", "403", "part:3000", "rest"]);
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(out, "SDKSettings.json"))).toBe(true);
    const curls = calls(e, "curl");
    expect(curls).toHaveLength(5);
    for (const c of curls) {
      // Each try starts from nothing: from a runner, a request for the rest of a cut-off
      // transfer (a Range request) was refused with a 403 18 times in a row. HTTPS only,
      // failing on an HTTP error.
      expect(c).toMatch(/^curl have=0 /);
      expect(c).not.toMatch(/--continue-at|--range|-C /);
      expect(c).toContain("--proto =https");
      expect(c).toContain("--fail");
      expect(c).toContain(URL_);
    }
    const [unpack] = calls(e, "unpack");
    expect(unpack).toMatch(new RegExp(`^unpack file:///\\S+ ${e.sha512} ${PREFIX} ${out}$`));
  });

  it("throws away a whole download whose SHA-512 is wrong and fetches it again", () => {
    const dir = tempDir("vimma-macsdk-");
    const e = fakeEngine(dir);
    const out = join(dir, "sdk");
    const r = run(e, out, ["junk", "rest"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/SHA-512/);
    expect(calls(e, "curl")).toHaveLength(2);
    expect(calls(e, "unpack")).toHaveLength(1);
  });

  it("gives up after its rounds, unpacking nothing", () => {
    const dir = tempDir("vimma-macsdk-");
    const e = fakeEngine(dir);
    const out = join(dir, "sdk");
    const r = run(e, out, ["403", "403", "403", "part:10", "403"], {
      FETCH_MACOS_SDK_DELAYS: "0 0 0 0 0",
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/could not fetch/i);
    expect(calls(e, "curl")).toHaveLength(5);
    expect(calls(e, "unpack")).toEqual([]);
    expect(existsSync(out)).toBe(false);
  });

  it("stops retrying at its deadline, so the job fails with its own message", () => {
    const dir = tempDir("vimma-macsdk-");
    const e = fakeEngine(dir);
    const out = join(dir, "sdk");
    const r = run(e, out, ["403", "403", "403", "rest"], {
      FETCH_MACOS_SDK_DELAYS: "0 1 1 1",
      FETCH_MACOS_SDK_DEADLINE: "1",
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/could not fetch/i);
    expect(calls(e, "curl").length).toBeLessThan(4);
    expect(existsSync(out)).toBe(false);
  });

  it("limits each try to 300 seconds", () => {
    const dir = tempDir("vimma-macsdk-");
    const e = fakeEngine(dir);
    const r = run(e, join(dir, "sdk"), ["rest"]);
    expect(r.status, r.stderr).toBe(0);
    expect(calls(e, "curl")[0]).toContain("--max-time 300");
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
});
