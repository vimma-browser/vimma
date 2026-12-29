import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "../../test/temp-dir.ts";
import { linuxRustVersion } from "../rust-toolchain.ts";

// docs/specs/release-pgo-lto.md, decision 18: a VIMMA_PGO=use build compiles Rust with the
// version the verified Firefox source's toolchain list gives Mozilla's own Linux build (the task
// aliased `linux64-rust`), so that rustc's LLVM reads the same bitcode as the bootstrapped clang
// at the cross-language LTO link, and a Firefox bump moves the version with it.

/** The shape of Firefox 162's taskcluster/kinds/toolchain/rust.yml, trimmed. */
const LIST = `---
task-defaults:
    description: "rust repack"
    run:
        script: repack_rust.py

linux64-rust-1.95:
    treeherder:
        symbol: TL(rust)
    run:
        arguments: [
            '--channel', '1.95.0',
            '--host', 'x86_64-unknown-linux-gnu',
            '--target', 'x86_64-unknown-linux-gnu',
        ]
        toolchain-alias:
            by-project:
                toolchains:
                    - linux64-rust-base
                    - linux64-rust-toolchain
                default:
                    - linux64-rust
                    - linux64-rust-base
                    - linux64-rust-toolchain

linux64-rust-1.95-dev:
    run:
        arguments: [
            '--channel', 'dev',
            '--host', 'x86_64-unknown-linux-gnu',
        ]
        toolchain-alias:
            by-project:
                default: linux64-rust-dev

linux64-rust-macos-1.95:
    run:
        arguments: [
            '--channel', '1.94.1',
            '--host', 'x86_64-unknown-linux-gnu',
        ]
        toolchain-alias:
            by-project:
                default:
                    - linux64-rust-macos
                    - linux64-rust-macos-toolchain
`;

const TOOL = fileURLToPath(new URL("../rust-toolchain.ts", import.meta.url));

describe("rust-toolchain.ts: the Rust version Mozilla builds this Firefox with", () => {
  it("names the channel of the task Mozilla's Linux build uses as linux64-rust", () => {
    expect(linuxRustVersion(LIST)).toBe("1.95.0");
  });

  it("refuses a channel that is not a fixed version", () => {
    for (const channel of ["stable", "dev", "nightly-2026-12-01", "1.95", "1.95.0;x", "1.95.0 "]) {
      const list = LIST.replace("'--channel', '1.95.0'", `'--channel', '${channel}'`);
      expect(() => linuxRustVersion(list), channel).toThrow(/not a fixed Rust version/);
    }
  });

  it("refuses a list without a linux64-rust task, or with two", () => {
    const none = LIST.replace("                    - linux64-rust\n", "");
    expect(() => linuxRustVersion(none)).toThrow(/no task is aliased linux64-rust/);
    const two = `${LIST}\nlinux64-rust-1.96:\n    run:\n        arguments: [\n            '--channel', '1.96.0',\n        ]\n        toolchain-alias:\n            by-project:\n                default:\n                    - linux64-rust\n`;
    expect(() => linuxRustVersion(two)).toThrow(/2 tasks are aliased linux64-rust/);
  });

  it("refuses a linux64-rust task with no channel, or with two", () => {
    const none = LIST.replace("            '--channel', '1.95.0',\n", "");
    expect(() => linuxRustVersion(none)).toThrow(/linux64-rust-1\.95 names 0 channels/);
    const two = LIST.replace(
      "'--channel', '1.95.0',",
      "'--channel', '1.95.0',\n            '--channel', '1.96.0',",
    );
    expect(() => linuxRustVersion(two)).toThrow(/linux64-rust-1\.95 names 2 channels/);
  });

  it("prints the version from --toolchains, or an ::error:: line and exits 1", () => {
    const dir = tempDir("vimma-rust-toolchain-");
    const good = join(dir, "rust.yml");
    writeFileSync(good, LIST);
    const ok = spawnSync(process.execPath, [TOOL, "--toolchains", good], { encoding: "utf8" });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toBe("1.95.0\n");

    const bad = join(dir, "bad.yml");
    writeFileSync(bad, LIST.replace("'1.95.0'", "'stable'"));
    const no = spawnSync(process.execPath, [TOOL, "--toolchains", bad], { encoding: "utf8" });
    expect(no.status).toBe(1);
    expect(no.stdout).toBe("");
    expect(no.stderr).toMatch(/^::error::.*not a fixed Rust version/m);
  });
});
