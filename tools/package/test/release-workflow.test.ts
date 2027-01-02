import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CORE_SCHEMA, load } from "js-yaml";
import { fileURLToPath } from "node:url";
import { tempDir } from "../../test/temp-dir.ts";
import { CTL_LICENSE_FILES, IDENTITY_REGEXP, pkgbuild, srcinfo } from "../package.ts";
import { macosSignJobs, notariseJobProblems } from "./notarise-job.ts";

// release.yml's gates (spec m6-packaging; docs/runbook/ci-release-packages.md, "Release packages").
// It starts only by workflow_dispatch: release-please.yml's release-build job starts it for the
// draft release it just created, and the maintainer re-runs it by hand. A workflow_dispatch run
// executes the release.yml of the branch it was started on, so every job refuses anything but a run
// from main. That guard stops accidental runs; what no other branch can obtain is the signature's
// identity, release.yml at refs/heads/main.
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const text = readFileSync(
  new URL("../../../.github/workflows/release.yml", import.meta.url),
  "utf8",
);

/** @returns job id -> its YAML block */
function jobs(): Map<string, string> {
  const body = text.slice(text.indexOf("\njobs:\n") + 7);
  const parts = body.split(/^ {2}([a-z][a-z0-9-]*):\n/m).slice(1);
  const map: Map<string, string> = new Map();
  for (let i = 0; i < parts.length; i += 2) map.set(parts[i] ?? "", parts[i + 1] ?? "");
  return map;
}

/**
 * The `on:` block of a workflow.
 */
const triggersOf = (file: string) =>
  file.slice(file.indexOf("\non:\n"), file.indexOf("\npermissions:"));

/**
 * The `run:` script of the step called `name` in `block`, unindented.
 */
function runOf(block: string, name: string) {
  const start = block.indexOf(`- name: ${name}\n`);
  expect(start, name).toBeGreaterThan(-1);
  const rest = block.slice(start + 1);
  const end = rest.search(/\n {6}- (?:name|uses):/);
  const step = end === -1 ? rest : rest.slice(0, end);
  const lines = step.slice(step.indexOf("run: |\n") + 8).split("\n");
  // the next step's comment lines are not part of this run
  while (lines.length > 0 && /^ {6}#|^\s*$/.test(lines.at(-1) ?? "")) lines.pop();
  return lines.map((l) => l.replace(/^ {10}/, "")).join("\n");
}

function condition(block: string) {
  const match = /^ {4}if: (>-\n(?: {6}.*\n)+|.*\n)/m.exec(block);
  return (match?.[1] ?? "").replace(/^>-\n/, "").replace(/\s+/g, " ").trim();
}

const NOTES_STEP = "Add the update steps and the third-party notice to the release notes";

describe("release.yml", () => {
  const all = jobs();

  it("has the jobs the spec lists", () => {
    expect([...all.keys()]).toEqual([
      "build",
      "ctl",
      "package",
      "package-sign",
      "packages",
      "mar-sign",
      "mar",
      "sign",
      "publish",
      "macos-ctl",
      "macos-build",
      "macos-unpack",
      "macos-notarise",
      "macos-pack",
      "macos-smoke",
      "macos-sign",
      "macos-publish",
      "macos-tap",
      "failure",
    ]);
  });

  it.each([...jobs().keys()])("job %s runs only when enabled, here, from main", (id) => {
    const cond = condition(all.get(id) ?? "");
    expect(cond).toContain(
      "vars.RELEASE_ENABLED == 'true' && github.repository == 'vimma-browser/vimma' && " +
        "github.ref == 'refs/heads/main'",
    );
    expect(cond).not.toContain("event_name");
  });

  // mar-sign's token is minted in update-publish.yml's job of that name, which it calls, for the
  // update key (spec m6a-updater §7); the caller grants it.
  it("only the sign jobs mint an OIDC token, only the publish jobs write contents", () => {
    for (const [id, block] of all) {
      expect(block.includes("id-token: write"), id).toBe(
        ["package-sign", "mar-sign", "sign", "macos-sign"].includes(id),
      );
      expect(block.includes("contents: write"), id).toBe(["publish", "macos-publish"].includes(id));
      // mar-sign's is a ceiling for the workflow it calls, whose start job never runs in a call
      // (pipeline-workflows.test.ts).
      expect(block.includes("actions: write"), id).toBe(
        ["macos-tap", "package-sign", "mar-sign"].includes(id),
      );
    }
    expect(text).toMatch(/^permissions: \{\}$/m);
  });

  it("has no pull_request, pull_request_target or push trigger", () => {
    expect(triggersOf(text)).not.toMatch(/pull_request|push:/);
  });

  // Publishing the draft must not build it again: the assets are already on it.
  it("starts only by workflow_dispatch with a tag, so publishing a release rebuilds nothing", () => {
    expect(triggersOf(text)).toMatch(
      /^\non:\n {2}workflow_dispatch:\n {4}inputs:\n {6}tag:\n(?: {8}.*\n)+ {6}replace_published:\n(?: {8}.*\n)+$/,
    );
    expect(text).not.toContain("github.event.release");
    expect(text).toMatch(/^ {2}TAG: \$\{\{ inputs\.tag \}\}$/m);
  });

  // Every signature names release.yml at refs/heads/main, whatever the tag points to, so the
  // build refuses a tag whose commit is not on main before anything else runs.
  it("builds only a vX.Y.Z tag whose commit is on main", () => {
    const build = all.get("build") ?? "";
    const check = runOf(build, "The tag is on main");
    expect(check).toContain(
      'gh api "repos/$GITHUB_REPOSITORY/compare/$sha...refs/heads/main" --jq .status',
    );
    expect(check).toMatch(/ahead\|identical\) ;;/);
    expect(build.indexOf("- name: Check the tag's form")).toBeLessThan(
      build.indexOf("- name: The tag is on main"),
    );
    expect(build.indexOf("- name: The tag is on main")).toBeLessThan(
      build.indexOf("uses: actions/checkout@"),
    );
    // the token is the step's, never the job's, so npm, Surfer and mach never see it
    const head = build.slice(0, build.indexOf("\n    steps:\n"));
    expect(head).not.toMatch(/GH_TOKEN/);
    expect(build.match(/GH_TOKEN: \$\{\{ github\.token \}\}/g)).toHaveLength(1);
  });

  // The tag is resolved to one commit once, checked, and that commit is what every job checks
  // out and publish re-checks: moving the tag during the two-hour build cannot swap the source.
  it("builds, packages and publishes the one commit it checked", () => {
    const build = all.get("build") ?? "";
    const check = runOf(build, "The tag is on main");
    expect(check).toContain(
      'sha=$(gh api "repos/$GITHUB_REPOSITORY/commits/refs/tags/$TAG" --jq .sha)',
    );
    expect(check).toContain(
      'gh api "repos/$GITHUB_REPOSITORY/compare/$sha...refs/heads/main" --jq .status',
    );
    expect(check).toContain('echo "sha=$sha" >> "$GITHUB_OUTPUT"');
    expect(build).toMatch(/^ {4}outputs:\n {6}sha: \$\{\{ steps\.tag\.outputs\.sha \}\}$/m);
    expect(build).toContain("ref: ${{ steps.tag.outputs.sha }}");
    expect(all.get("package")).toContain("ref: ${{ needs.build.outputs.sha }}");
    expect(text).not.toContain("ref: refs/tags/");
    const publish = all.get("publish") ?? "";
    expect(publish).toMatch(/^ {4}needs: \[build, package, packages, mar, sign\]$/m);
    expect(publish).toContain("SHA: ${{ needs.build.outputs.sha }}");
    expect(runOf(publish, "Upload to the GitHub Release")).toContain(
      '[ "$(gh api "repos/$GITHUB_REPOSITORY/commits/refs/tags/$TAG" --jq .sha)" = "$SHA" ]',
    );
  });

  // Builds are not bit-for-bit reproducible: new files under a published release would no longer
  // match the PKGBUILD the AUR has or the SHA256SUMS users saved. Only a draft gets uploads,
  // unless the run says replace_published.
  it("uploads only to a draft unless told to replace a published release", () => {
    expect(triggersOf(text)).toMatch(
      / {6}replace_published:\n(?: {8}.*\n)*? {8}type: boolean\n(?: {8}.*\n)*? {8}default: false\n/,
    );
    const publish = all.get("publish") ?? "";
    expect(publish).toContain("REPLACE_PUBLISHED: ${{ inputs.replace_published }}");
    const upload = runOf(publish, "Upload to the GitHub Release");
    expect(upload).toContain('if [ "$draft" != true ] && [ "$REPLACE_PUBLISHED" != true ]; then');
    expect(upload.indexOf("REPLACE_PUBLISHED")).toBeLessThan(upload.indexOf("gh release upload"));
  });

  // The AUR is public at once: it gets a package only after the maintainer publishes (aur.yml).
  it("never pushes to the AUR", () => {
    expect(text).not.toMatch(/aur\.archlinux\.org|AUR_SSH_KEY|git push/);
  });

  // gh release edit resends the tag of a draft (#311); the job checks the draft is still on it.
  it("uploads to the release by its tag and leaves the draft on that tag", () => {
    const publish = all.get("publish") ?? "";
    const notes = runOf(publish, NOTES_STEP);
    expect(notes).toContain(
      'gh release edit "$TAG" --repo "$GITHUB_REPOSITORY" --notes-file notes.md',
    );
    expect(notes).toMatch(
      /gh release view "\$TAG" --repo "\$GITHUB_REPOSITORY" --json tagName --jq \.tagName\)" = "\$TAG" \]/,
    );
    expect(publish).not.toMatch(/tag_name|--draft|--tag|--method/);
    // its only API call reads the tag's commit
    expect(publish.match(/gh api/g)).toHaveLength(1);
  });

  /**
   * Runs the publish job's notes step against a stub `gh` that keeps the release body in a file,
   * with `dist/notes/` as tools/package/package.ts writes it.
   * @param body the release notes before the step
   * @param runs how many times the step runs, as re-runs of the job do
   */
  const editNotes = (body: string, runs: number = 1) => {
    const dir = mkdtempSync(join(tmpdir(), "release-notes-"));
    try {
      const work = join(dir, "work");
      execFileSync("mkdir", ["-p", join(dir, "bin"), join(work, "dist/notes")]);
      writeFileSync(join(work, "dist/notes/updating.md"), "### Updating\n\nsteps\n");
      writeFileSync(join(work, "dist/notes/third-party.md"), "### Third-party notice\n\nnotice\n");
      const stored = join(dir, "body");
      const edits = join(dir, "edits");
      writeFileSync(stored, body);
      writeFileSync(edits, "");
      // gh release view <tag> --repo <r> --json body|tagName --jq …; gh release edit … --notes-file f
      writeFileSync(
        join(dir, "bin", "gh"),
        `#!/bin/sh
case "$2 $6 $7" in
  "view --json body") cat "${stored}"; echo ;;
  "view --json tagName") echo "$TAG" ;;
  "edit --notes-file "*) cp "$7" "${stored}"; echo "$3" >> "${edits}" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`,
        { mode: 0o755 },
      );
      const script = runOf(all.get("publish") ?? "", NOTES_STEP);
      for (let i = 0; i < runs; i++) {
        execFileSync("bash", ["-e", "-c", script], {
          cwd: work,
          encoding: "utf8",
          stdio: "pipe",
          env: {
            PATH: `${join(dir, "bin")}:${process.env.PATH}`,
            HOME: dir,
            TAG: "v0.1.7",
            GITHUB_REPOSITORY: "vimma-browser/vimma",
          },
        });
      }
      return {
        body: readFileSync(stored, "utf8"),
        edits: readFileSync(edits, "utf8").split("\n").filter(Boolean),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const changelog = "## [0.1.7](https://example.invalid) (2026-10-20)\n\n### Features\n\n* x";

  // Vimma 0.1.6 on a Mac shows the Linux tarball command and links to these notes (#410).
  it("the notes start with the update steps and end with the third-party notice", () => {
    const { body, edits } = editNotes(changelog);
    expect(edits).toEqual(["v0.1.7"]);
    expect(body).toBe(
      `### Updating\n\nsteps\n\n${changelog}\n\n### Third-party notice\n\nnotice\n`,
    );
  });

  it("a re-run adds neither part again and does not edit the release", () => {
    const once = editNotes(changelog).body;
    const { body, edits } = editNotes(changelog, 2);
    expect(body).toBe(once);
    expect(edits).toEqual(["v0.1.7"]);
  });

  // a release whose notes an older release.yml already gave the third-party notice
  it("notes with only the third-party notice get the update steps alone", () => {
    const { body } = editNotes(`${changelog}\n\n### Third-party notice\n\nnotice`);
    expect(body.match(/^### Updating$/gm)).toHaveLength(1);
    expect(body.match(/^### Third-party notice$/gm)).toHaveLength(1);
    expect(body.startsWith("### Updating\n")).toBe(true);
  });

  // Spec macos-build, decisions 12 and 13: the macOS .dmg joins the release through jobs of its
  // own, which no Linux job waits for, so a macOS failure cannot hold back a Linux release.
  describe("the macOS jobs", () => {
    const MACOS = [
      "macos-ctl",
      "macos-build",
      "macos-unpack",
      "macos-notarise",
      "macos-pack",
      "macos-smoke",
      "macos-sign",
      "macos-publish",
      "macos-tap",
    ];

    it.each(MACOS)("%s also needs MACOS_RELEASE_ENABLED", (id) => {
      expect(condition(all.get(id) ?? "")).toContain("vars.MACOS_RELEASE_ENABLED == 'true'");
    });

    it("no Linux job needs a macOS job", () => {
      for (const id of ["build", "package", "sign", "publish"]) {
        const needs = /^ {4}needs: (.*)$/m.exec(all.get(id) ?? "")?.[1] ?? "";
        expect(needs, id).not.toContain("macos");
      }
    });

    it("macos-build stops at the same measured limit as macos.yml's build", () => {
      const limit = (block: string) => /^ {4}timeout-minutes: (\d+)$/m.exec(block)?.[1];
      const weekly = readFileSync(
        new URL("../../../.github/workflows/macos.yml", import.meta.url),
        "utf8",
      );
      expect(limit(all.get("macos-build") ?? "")).toBe(limit(weekly));
      expect(limit(weekly)).toBeDefined();
    });

    it("macos-build checks the tag like build, then cross-builds with the key", () => {
      const block = all.get("macos-build") ?? "";
      expect(runOf(block, "Check the tag's form")).toBe(
        runOf(all.get("build") ?? "", "Check the tag's form"),
      );
      expect(runOf(block, "The tag is on main")).toBe(
        runOf(all.get("build") ?? "", "The tag is on main"),
      );
      expect(block.indexOf("- name: The tag is on main")).toBeLessThan(
        block.indexOf("uses: actions/checkout@"),
      );
      expect(block).toContain("ref: ${{ steps.tag.outputs.sha }}");
      expect(block).toMatch(/^ {4}outputs:\n {6}sha: \$\{\{ steps\.tag\.outputs\.sha \}\}$/m);
      expect(block).toMatch(/^ {4}environment: build$/m);
      expect(block).toMatch(/^ {10}SURFER_PLATFORM: darwin$/m);
      // as macos.yml: the runner's rustc has only the host's standard library
      expect(block).toMatch(/^ {8}run: rustup target add aarch64-apple-darwin$/m);
      expect(block.indexOf("rustup target add")).toBeLessThan(block.indexOf("surfer build"));
      const pack = runOf(block, "Package, ad hoc sign and checksum the dmg");
      expect(pack).toContain("tools/package/macos-dmg.sh");
      expect(pack).toContain('dmg="vimma-${TAG#v}-macos-aarch64.dmg"');
      // the Homebrew cask pins the dmg's SHA-256 and is listed beside it (spec macos-homebrew)
      expect(pack).toContain(
        'node tools/package/cask.ts --tag "$TAG" --dmg "release-macos/$dmg" --out release-macos/vimma.rb',
      );
      expect(pack).toContain('sha256sum "$dmg" vimma.rb > SHA256SUMS-macos');
      expect(block.match(/GH_TOKEN: \$\{\{ github\.token \}\}/g)).toHaveLength(1);
    });

    it("macos-smoke runs the dmg on a hosted Mac and ties its version line to the tag", () => {
      const block = all.get("macos-smoke") ?? "";
      expect(block).toMatch(/^ {4}needs: \[macos-build, macos-pack\]$/m);
      expect(block).toMatch(/^ {4}runs-on: macos-15$/m);
      expect(block).toContain("ref: ${{ needs.macos-build.outputs.sha }}");
      expect(block).toContain("shasum -a 256 -c SHA256SUMS-macos");
      expect(block).toContain("codesign --verify --deep --strict");
      expect(block).toContain('case "$expected" in "Vimma ${TAG#v} · Firefox "*) ;;');
      expect(block).toContain("--screenshot");
      // Vimma's icon and bundle identifier, as macos.yml's smoke checks them
      expect(block).toContain('tools/package/macos-app-check.sh "$APP"');
    });

    // Spec macos-build, sub-PR 4 (#612): the release's own vimma-ctl drives the app headless
    // through the e2e smoke scenarios before anything is signed or published.
    it("macos-smoke runs the e2e smoke scenarios through the app's vimma-ctl", () => {
      const block = all.get("macos-smoke") ?? "";
      expect(block).toMatch(/- name: The e2e smoke scenarios\n {8}timeout-minutes: 10\n/);
      const run = runOf(block, "The e2e smoke scenarios");
      expect(run).toContain("for scenario in m0-happy-path m0-content-actor; do");
      expect(run).toContain('node tools/e2e/e2e.ts --headless --build "$APP"');
      expect(run).toContain('--vimma-ctl "$APP/Contents/MacOS/vimma-ctl"');
      expect(run).toContain('--filter "$scenario"');
      expect(block.indexOf("- name: The e2e smoke scenarios")).toBeGreaterThan(
        block.indexOf("- name: Smoke check"),
      );
    });

    // Spec macos-homebrew, decision 14: the repacked dmg keeps Vimma's window art and icon.
    it("macos-smoke checks the mounted dmg's window art and volume icon", () => {
      const mount = runOf(all.get("macos-smoke") ?? "", "Mount the dmg and copy the app out");
      const check = mount.indexOf('tools/package/macos-dmg-check.sh "$RUNNER_TEMP/vimma-dmg"');
      expect(check).toBeGreaterThan(mount.indexOf("hdiutil attach"));
      expect(check).toBeLessThan(mount.indexOf("hdiutil detach"));
    });

    // Spec macos-homebrew, decision 9: Homebrew lints the cask and installs the release's dmg
    // through it before anything is signed.
    it("macos-smoke checks the cask with brew and installs the dmg through it", () => {
      const check = runOf(all.get("macos-smoke") ?? "", "The Homebrew cask installs the dmg");
      expect(check).toContain(
        'tools/package/cask-check.sh release-macos/vimma.rb "release-macos/vimma-${TAG#v}-macos-aarch64.dmg"',
      );
    });

    it("macos-sign signs the dmg and its checksums, and runs no repository code", () => {
      const block = all.get("macos-sign") ?? "";
      expect(block).toMatch(/^ {4}needs: \[macos-build, macos-smoke\]$/m);
      expect(condition(block)).toContain("vars.SIGNING_ENABLED == 'true'");
      expect(block).not.toContain("actions/checkout@");
      expect(block).toMatch(
        /for f in dist\/vimma-\*-macos-aarch64\.dmg dist\/vimma\.rb dist\/SHA256SUMS-macos; do/,
      );
    });

    // A Linux release is often published before the slower macOS build ends. Adding the macOS
    // files to it changes nothing users or the AUR already have; replacing them needs the flag.
    it("macos-publish adds only the macOS files, and replaces them only when told", () => {
      const block = all.get("macos-publish") ?? "";
      expect(block).toMatch(/^ {4}needs: \[macos-build, macos-smoke, macos-sign\]$/m);
      expect(block).toContain("SHA: ${{ needs.macos-build.outputs.sha }}");
      expect(block).toContain("REPLACE_PUBLISHED: ${{ inputs.replace_published }}");
      expect(block).not.toContain("actions/checkout@");
      const upload = runOf(block, "Add the dmg to the GitHub Release");
      expect(upload).toContain(
        '[ "$(gh api "repos/$GITHUB_REPOSITORY/commits/refs/tags/$TAG" --jq .sha)" = "$SHA" ]',
      );
      expect(upload).toContain('if [ "$draft" != true ] && [ "$REPLACE_PUBLISHED" != true ]; then');
      expect(upload).toMatch(
        /gh release upload "\$TAG" dist\/vimma-\*-macos-aarch64\.dmg\* dist\/vimma\.rb\* dist\/SHA256SUMS-macos\* --clobber/,
      );
      expect(upload).toContain(
        'select(test("-macos-aarch64\\\\.dmg|^vimma\\\\.rb|^SHA256SUMS-macos"))',
      );
      expect(upload.indexOf("REPLACE_PUBLISHED")).toBeLessThan(upload.indexOf("gh release upload"));
      expect(block).not.toMatch(/gh release edit|--notes/);
    });

    // homebrew.yml reads only a published release; publishing usually comes before the macOS
    // files, and that run finds no cask. GITHUB_TOKEN may dispatch a workflow, so macos-tap starts
    // homebrew.yml again once the files are on a published release.
    it("macos-tap starts homebrew.yml on main once the cask is on a published release", () => {
      const block = all.get("macos-tap") ?? "";
      expect(block).toMatch(/^ {4}needs: macos-publish$/m);
      expect(block).toMatch(
        /^ {4}permissions:\n {6}actions: write(?: #.*)?\n {6}contents: read(?: #.*)?\n {4}[a-z]/m,
      );
      expect(block).not.toMatch(/actions\/checkout|setup-node|node /);
      const start = runOf(block, "Start homebrew.yml for a published release");
      expect(start).toContain(
        '"https://api.github.com/repos/$GITHUB_REPOSITORY/releases/tags/$TAG"',
      );
      expect(start).toContain('jq -e --arg f "vimma.rb"');
      expect(start).toContain(
        'gh api --method POST "repos/$GITHUB_REPOSITORY/actions/workflows/homebrew.yml/dispatches" \\',
      );
      expect(start).toContain('-f ref=main -f "inputs[tag]=$TAG"');
      // a draft published after its macOS files: homebrew.yml's start job, which publishing
      // runs, starts the tap push then; nothing is left to start by hand
      expect(start).toContain(
        'echo "::notice::$TAG is a draft; publishing it starts homebrew.yml, which pushes the cask"',
      );
      expect(start).not.toContain("gh workflow run homebrew.yml");
    });

    // Spec macos-homebrew, decision 16: the macOS update manifest needs the .dmg on a published
    // release, which, like the cask, usually comes after the release is published.
    it("macos-tap starts the macOS update manifest once the .dmg is on a published release", () => {
      const block = all.get("macos-tap") ?? "";
      const step = block.slice(
        block.indexOf("- name: Start update-publish.yml for the macOS manifest"),
      );
      expect(step).toMatch(/^ {8}if: vars\.UPDATES_ENABLED == 'true'$/m);
      const start = runOf(block, "Start update-publish.yml for the macOS manifest");
      expect(start).toContain(
        '"https://api.github.com/repos/$GITHUB_REPOSITORY/releases/tags/$TAG"',
      );
      expect(start).toContain(
        'if [ "$code" = 200 ] && jq -e --arg f "vimma-${TAG#v}-macos-aarch64.dmg" \\',
      );
      expect(start).toContain(
        'gh api --method POST "repos/$GITHUB_REPOSITORY/actions/workflows/update-publish.yml/dispatches" \\',
      );
      expect(start).toContain('-f ref=main -f "inputs[tag]=$TAG" -f "inputs[target]=macos"');
    });

    // Spec macos-build, sub-PR 7: Developer ID signing and notarisation. Three jobs, each on its own
    // runner: the disk-image tools macos-build hands over never share a runner with the secrets.
    describe("Developer ID", () => {
      const SECRETS = [
        "APPLE_DEVELOPER_ID_P12",
        "APPLE_DEVELOPER_ID_P12_PASSWORD",
        "APPLE_NOTARY_API_KEY",
        "APPLE_TEAM_ID",
      ];
      const unpack = all.get("macos-unpack") ?? "";
      const notarise = all.get("macos-notarise") ?? "";
      const pack = all.get("macos-pack") ?? "";

      it.each([
        ["macos-unpack", "macos-build"],
        ["macos-notarise", "[macos-build, macos-unpack]"],
        ["macos-pack", "[macos-build, macos-unpack, macos-notarise]"],
      ])("%s runs only when MACOS_SIGNING is developer-id, after %s", (id, needs) => {
        const block = all.get(id) ?? "";
        expect(block).toContain(`    needs: ${needs}\n`);
        expect(condition(block)).toContain("vars.MACOS_SIGNING == 'developer-id'");
        expect(block).toMatch(/^ {4}runs-on: ubuntu-24\.04$/m);
        expect(block).toMatch(/^ {4}timeout-minutes: \d+$/m);
        expect(block).toMatch(/^ {4}permissions:\n {6}contents: read\n {4}[a-z]/m);
        expect(block).not.toMatch(/id-token|contents: write|GH_TOKEN|github\.token|cache:/);
        expect(block).toContain("ref: ${{ needs.macos-build.outputs.sha }}");
        expect(block).toMatch(/persist-credentials: false/);
        for (const use of block.match(/uses: \S+/g) ?? []) {
          expect(use).toMatch(/^uses: [\w./-]+@[0-9a-f]{40}$/);
        }
      });

      it("the Apple secrets come from the macos-sign environment, in macos-notarise alone", () => {
        expect(notarise).toMatch(/^ {4}environment: macos-sign$/m);
        expect(text.match(/environment: macos-sign/g)).toHaveLength(1);
        // read from the parsed YAML, so `environment: { name: ... }` or a quoted name counts too
        expect(macosSignJobs(text)).toEqual(["macos-notarise"]);
        const pack = "  macos-pack:\n    needs: [macos-build, macos-unpack, macos-notarise]\n";
        for (const form of [
          "    environment:\n      name: macos-sign\n",
          '    environment: "macos-sign"\n',
          "    environment: { name: 'macos-sign' }\n",
        ]) {
          expect(text, "the mutation applies").toContain(pack);
          expect(macosSignJobs(text.replace(pack, pack + form)), form).toEqual([
            "macos-notarise",
            "macos-pack",
          ]);
        }
        for (const name of SECRETS) {
          for (const [id, block] of all) {
            expect(block.includes(`secrets.${name}`), `${id} reads ${name}`).toBe(
              id === "macos-notarise",
            );
          }
        }
      });

      // A compromised build could hand over a tool that waits for the key: the job with the
      // secrets downloads only the unpacked volume, as data, and runs only the pinned rcodesign.
      // It must equal its golden copy (tools/package/test/macos-notarise.golden.txt), so any change
      // to it is a change to that file, which review reads (tools/package/test/notarise-job.ts).
      it("the macos-sign job runs no binary of the build: only the pinned rcodesign", () => {
        expect(notariseJobProblems(notarise, text)).toEqual([]);
        expect(notarise).not.toMatch(
          /dmg-tools|DMG_TOOLS|macos-dmg-tools|chmod|mach|node |npm|npx/,
        );
      });

      /**
       * A mutation of the job, or of the whole workflow when `where` is "workflow".
       */
      const MUTATIONS: Array<[string, (b: string) => string, RegExp, ("job" | "workflow")?]> = [
        [
          "another action",
          (b) =>
            b.replace(
              "      - name: rcodesign (pinned)",
              "      - uses: actions/cache@0400d5f644dc74513175e3cd8d07132dd4860809 # v4\n" +
                "        with:\n          path: x\n          key: x\n\n      - name: rcodesign (pinned)",
            ),
          /golden/,
        ],
        [
          "an action not pinned to a commit",
          (b) => b.replace(/actions\/checkout@[0-9a-f]{40}/, "actions/checkout@v7"),
          /not pinned/,
        ],
        [
          "an action pinned to another commit than elsewhere in release.yml",
          (b) =>
            b.replace(
              /actions\/checkout@[0-9a-f]{40}/,
              "actions/checkout@0123456789abcdef0123456789abcdef01234567",
            ),
          /elsewhere/,
        ],
        [
          "the job's shell default removed",
          (b) => b.replace("    defaults:\n      run:\n        shell: bash\n", ""),
          /golden/,
        ],
        [
          "the dmg tools downloaded",
          (b) =>
            b.replace(
              "name: macos-volume\n          path: macos-volume",
              "name: macos-dmg-tools\n          path: dmg-tools",
            ),
          /golden/,
        ],
        [
          "a one-line run",
          (b) =>
            b.replace(
              'run: |\n          tools/package/fetch-rcodesign.sh "$RUNNER_TEMP/rcodesign"',
              "run: ./dmg-tools/dmg --version",
            ),
          /golden/,
        ],
        [
          "a command after a ;",
          (b) => b.replace('mkdir "$RUNNER_TEMP/volume"', 'mkdir "$RUNNER_TEMP/volume"; ./evil'),
          /golden/,
        ],
        [
          "a pipe",
          (b) =>
            b.replace(
              'rm -rf "$RUNNER_TEMP/apple-signing"',
              'rm -rf "$RUNNER_TEMP/apple-signing" | sh',
            ),
          /golden/,
        ],
        [
          "a substitution",
          (b) => b.replace('mkdir "$RUNNER_TEMP/volume"', 'mkdir "$(curl -s x)"'),
          /golden/,
        ],
        [
          "a command named by a variable",
          (b) => b.replace('mkdir "$RUNNER_TEMP/volume"', '"$RUNNER_TEMP/tool"'),
          /golden/,
        ],
        [
          "an assignment prefix",
          (b) => b.replace('mkdir "$RUNNER_TEMP/volume"', "LD_PRELOAD=x ./evil"),
          /golden/,
        ],
        ["a command after then", (b) => b.replace("then\n", "then bash -c x\n"), /golden/],
        // the bypasses the parsing check missed
        [
          "backticks",
          (b) => b.replace('mkdir "$RUNNER_TEMP/volume"', 'mkdir "`./evil`"'),
          /golden/,
        ],
        [
          "if ./evil; then",
          (b) => b.replace('[ -z "$missing" ] || exit 1', "if ./evil; then exit 1; fi"),
          /golden/,
        ],
        [
          "else ./evil",
          (b) =>
            b.replace(
              "              missing=1\n",
              "              missing=1\n            else ./evil\n",
            ),
          /golden/,
        ],
        [
          "a lone &",
          (b) => b.replace('mkdir "$RUNNER_TEMP/volume"', './evil & mkdir "$RUNNER_TEMP/volume"'),
          /golden/,
        ],
        [
          "a process substitution",
          (b) => b.replace('mkdir "$RUNNER_TEMP/volume"', "mkdir <(./evil)"),
          /golden/,
        ],
        [
          "tar -I",
          (b) => b.replace("tar -xf macos-volume", "tar -I ./evil -xf macos-volume"),
          /golden/,
        ],
        [
          "tar --to-command",
          (b) => b.replace("tar -xf macos-volume", "tar --to-command=./evil -xf macos-volume"),
          /golden/,
        ],
        [
          "tar --checkpoint-action",
          (b) =>
            b.replace(
              "tar -xf macos-volume",
              "tar --checkpoint=1 --checkpoint-action=exec=./evil -xf macos-volume",
            ),
          /golden/,
        ],
        [
          "a step's shell:",
          (b) =>
            b.replace(
              "      - name: The unsigned app\n",
              "      - name: The unsigned app\n        shell: ./evil {0}\n",
            ),
          /golden/,
        ],
        [
          "a step's BASH_ENV",
          (b) =>
            b.replace(
              "      - name: The unsigned app\n",
              "      - name: The unsigned app\n        env:\n          BASH_ENV: ./evil\n",
            ),
          /golden/,
        ],
        [
          "LD_PRELOAD in the sign step",
          (b) =>
            b.replace(
              "          RCODESIGN: ${{ runner.temp }}/rcodesign/rcodesign\n",
              "          RCODESIGN: ${{ runner.temp }}/rcodesign/rcodesign\n          LD_PRELOAD: ./evil.so\n",
            ),
          /golden/,
        ],
        [
          "a step's working-directory:",
          (b) =>
            b.replace(
              "      - name: The unsigned app\n",
              "      - name: The unsigned app\n        working-directory: macos-volume\n",
            ),
          /golden/,
        ],
        [
          "job defaults.run.shell",
          (b) =>
            b.replace(
              "    environment: macos-sign\n",
              "    environment: macos-sign\n    defaults:\n      run:\n        shell: ./evil {0}\n",
            ),
          /golden/,
        ],
        [
          "a job key behind a job-level comment",
          (b) =>
            b.replace(
              "          if-no-files-found: error\n",
              "          if-no-files-found: error\n\n  # a comment\n    defaults:\n      run:\n        shell: ./evil {0}\n",
            ),
          /golden/,
        ],
        [
          "a job container:",
          (b) =>
            b.replace(
              "    environment: macos-sign\n",
              "    environment: macos-sign\n    container: evil/image\n",
            ),
          /golden/,
        ],
        [
          "a step added after the credentials",
          (b) =>
            b.replace(
              "      - name: Delete the signing credentials",
              "      - name: Extra\n        run: |\n          tar -cf x.tar .\n\n      - name: Delete the signing credentials",
            ),
          /golden/,
        ],
        [
          "workflow defaults.run.shell",
          (b) =>
            b.replace(
              "\npermissions: {}\n",
              "\npermissions: {}\n\ndefaults:\n  run:\n    shell: ./evil {0}\n",
            ),
          /workflow/,
          "workflow",
        ],
        [
          "a workflow env",
          (b) =>
            b.replace(
              "  TAG: ${{ inputs.tag }}\n",
              "  TAG: ${{ inputs.tag }}\n  BASH_ENV: ./evil\n",
            ),
          /workflow/,
          "workflow",
        ],
      ];

      // Each rule of the check, shown to catch a change that breaks it.
      it.each([...MUTATIONS])("the check catches %s", (_name, mutate, problem, where = "job") => {
        const mutatedText = where === "workflow" ? mutate(text) : text;
        const mutated = where === "workflow" ? notarise : mutate(notarise);
        expect(where === "workflow" ? mutatedText : mutated, "the mutation applies").not.toBe(
          where === "workflow" ? text : notarise,
        );
        expect(notariseJobProblems(mutated, mutatedText).join("\n")).toMatch(problem);
      });

      // The unpack tools write the volume that is signed. A job's outputs cannot be changed by
      // another job, while an artifact can be replaced by any job of the run: macos-build hands
      // over only the hash of its manifest, and macos-notarise compares its own, before any
      // credential exists.
      it("macos-notarise checks the app against macos-build's manifest hash before the credentials", () => {
        const step = notarise.slice(notarise.indexOf("- name: The unsigned app"));
        expect(step).toMatch(
          /^ {10}MANIFEST_SHA256: \$\{\{ needs\.macos-build\.outputs\.manifest_sha256 \}\}$/m,
        );
        const run = runOf(notarise, "The unsigned app");
        // the script's own status decides, not that of a pipe into sha256sum
        expect(run).toContain(
          'if ! tools/package/macos-app-manifest.sh "$RUNNER_TEMP/volume/Vimma.app" > "$RUNNER_TEMP/unpacked.manifest"; then',
        );
        expect(run).toContain('sum=$(sha256sum < "$RUNNER_TEMP/unpacked.manifest")');
        expect(run).toContain('[ "${sum%% *}" = "$MANIFEST_SHA256" ]');
        expect(notarise).toMatch(/^ {4}defaults:\n {6}run:\n {8}shell: bash\n/m);
        expect(notarise).toMatch(/^ {4}needs: \[macos-build, macos-unpack\]$/m);
        expect(notarise.indexOf("- name: The unsigned app")).toBeLessThan(
          notarise.indexOf("- name: Signing credentials"),
        );
        expect(text).not.toContain("macos-app-manifest\n");
        const build = all.get("macos-build") ?? "";
        expect(build).toMatch(
          /^ {6}manifest_sha256: \$\{\{ steps\.package\.outputs\.manifest_sha256 \}\}$/m,
        );
        expect(build).toMatch(
          /- name: Package, ad hoc sign and checksum the dmg\n {8}id: package\n/,
        );
        const pack = runOf(build, "Package, ad hoc sign and checksum the dmg");
        expect(pack).toContain(
          'echo "manifest_sha256=$(sha256sum < "$VIMMA_APP_MANIFEST" | cut -d " " -f 1)" >> "$GITHUB_OUTPUT"',
        );
      });

      // Proof of concept: a directory whose name holds a newline makes the manifest script stop
      // partway. If what it printed before stopping is hashed anyway, an attacker who has find
      // visit that directory last matches the real manifest and gets the hidden files signed.
      // The step runs here under plain `bash -e`, without pipefail, as GitHub's default shell.
      it("a manifest script that stops partway never passes the hash check", () => {
        const dir = mkdtempSync(join(tmpdir(), "vimma-poc-"));
        try {
          const volume = join(dir, "volume");
          const app = join(volume, "Vimma.app");
          mkdirSync(join(app, "Contents/MacOS/hidden\nsub"), { recursive: true });
          writeFileSync(join(app, "Contents/MacOS/vimma"), "binary\n");
          writeFileSync(join(app, "Contents/MacOS/hidden\nsub/payload"), "mach-o\n");
          mkdirSync(join(dir, "macos-volume"));
          execFileSync("tar", [
            "-C",
            volume,
            "-cf",
            join(dir, "macos-volume/macos-volume.tar"),
            ".",
          ]);
          symlinkSync(join(REPO_ROOT, "tools"), join(dir, "tools"));
          const partial = spawnSync(join(REPO_ROOT, "tools/package/macos-app-manifest.sh"), [app], {
            encoding: "utf8",
          }).stdout;
          const runner = join(dir, "runner");
          mkdirSync(runner);
          const step = spawnSync("bash", ["-e", "-c", runOf(notarise, "The unsigned app")], {
            cwd: dir,
            encoding: "utf8",
            env: {
              PATH: process.env.PATH,
              RUNNER_TEMP: runner,
              MANIFEST_SHA256: createHash("sha256").update(partial).digest("hex"),
            },
          });
          expect(step.status, "HASH MATCHES despite hidden subtree").not.toBe(0);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      });

      it("writes the credentials to owner-only files and fails when one is missing", () => {
        const creds = runOf(notarise, "Signing credentials");
        for (const name of SECRETS) expect(creds).toContain(name);
        expect(creds).toContain("::error::");
        expect(creds).toContain("exit 1");
        expect(creds).toContain("umask 077");
        expect(creds).toContain('dir="$RUNNER_TEMP/apple-signing"');
        expect(creds).toMatch(/base64 -d > "\$dir\/developer-id\.p12"/);
        // a secret is never echoed, traced or passed as an argument to anything but printf
        expect(creds).not.toMatch(/set -x|echo "?\$APPLE|cat .*apple-signing/);
        for (const block of all.values()) expect(block).not.toMatch(/echo "?\$\{?APPLE_/);
        expect(notarise.indexOf("- name: Signing credentials")).toBeLessThan(
          notarise.indexOf("- name: Sign with the Developer ID, notarise and staple"),
        );
        expect(runOf(notarise, "Sign with the Developer ID, notarise and staple")).toContain(
          'tools/package/macos-sign-app.sh "$RUNNER_TEMP/volume/Vimma.app"',
        );
      });

      it("removes the credentials in an always() step before anything is uploaded", () => {
        const step = notarise.slice(notarise.indexOf("- name: Delete the signing credentials"));
        expect(step).toMatch(/^ {8}if: always\(\)$/m);
        expect(runOf(notarise, "Delete the signing credentials").trim()).toBe(
          'rm -rf "$RUNNER_TEMP/apple-signing"',
        );
        expect(notarise.indexOf("- name: Delete the signing credentials")).toBeLessThan(
          notarise.indexOf("actions/upload-artifact@"),
        );
        expect(notarise).not.toMatch(/path: .*apple-signing/);
        expect(notarise).toMatch(/name: macos-signed-app\n/);
      });

      it("macos-unpack runs the handed-over tools on the ad hoc dmg, with no secret", () => {
        expect(unpack).not.toMatch(/environment:|secrets\./);
        const check = runOf(unpack, "Unpack the ad hoc dmg");
        expect(check).toContain("sha256sum -c SHA256SUMS-macos");
        expect(check).toContain('tools/package/macos-dmg-unpack.sh "release-macos/$dmg" volume');
        // tar keeps the links and modes that a zipped artifact would lose
        expect(check).toContain("tar -C volume -cf macos-volume.tar .");
        expect(unpack).toMatch(/name: macos-volume\n/);
      });

      it("macos-pack packs the signed app with the handed-over tools, then the cask and sums", () => {
        expect(pack).not.toMatch(/environment:|secrets\./);
        const step = runOf(pack, "Pack the signed app");
        expect(step).toContain('tools/package/macos-dmg-pack.sh volume "release-macos/$dmg"');
        const cask = runOf(pack, "The cask and checksums for the signed dmg");
        expect(cask).toContain(
          'node tools/package/cask.ts --notarised --tag "$TAG" --dmg "release-macos/$dmg" --out release-macos/vimma.rb',
        );
        expect(cask).toContain('sha256sum "$dmg" vimma.rb > SHA256SUMS-macos');
        expect(cask).toContain("$GITHUB_STEP_SUMMARY");
        expect(pack).toMatch(/name: macos\n {10}path: release-macos\/\n {10}overwrite: true/);
      });

      it("macos-build hands its disk-image tools over only for a Developer ID release", () => {
        const build = all.get("macos-build") ?? "";
        const tools = build.slice(build.indexOf("- name: Disk-image tools for macos-unpack"));
        expect(tools).toMatch(/^ {8}if: vars\.MACOS_SIGNING == 'developer-id'$/m);
        expect(runOf(build, "Disk-image tools for macos-unpack")).toContain(
          'bootstrap_toolchain("hfsplus/newfs_hfs")',
        );
        expect(build).toMatch(/name: macos-dmg-tools\n/);
      });

      it("a release without Developer ID says so in the job summary", () => {
        const build = all.get("macos-build") ?? "";
        const step = build.slice(build.indexOf("- name: Say the dmg is ad hoc signed"));
        expect(step).toMatch(/^ {8}if: vars\.MACOS_SIGNING != 'developer-id'$/m);
        const say = runOf(build, "Say the dmg is ad hoc signed");
        expect(say).toContain("$GITHUB_STEP_SUMMARY");
        expect(say).toMatch(/ad hoc/);
        expect(say).toMatch(/not notarised/);
      });

      // Once MACOS_SIGNING is developer-id, a skipped or failed signing job stops the release;
      // an ad hoc dmg is never published in its place.
      it("macos-smoke takes the ad hoc dmg only when Developer ID is off", () => {
        const smoke = all.get("macos-smoke") ?? "";
        expect(smoke).toMatch(/^ {4}needs: \[macos-build, macos-pack\]$/m);
        const cond = condition(smoke);
        expect(cond).toMatch(/^!cancelled\(\) && /);
        expect(cond).toContain("needs.macos-build.result == 'success'");
        expect(cond).toContain(
          "(needs.macos-pack.result == 'success' || " +
            "(needs.macos-pack.result == 'skipped' && vars.MACOS_SIGNING != 'developer-id'))",
        );
      });

      // A job whose ancestor was skipped is skipped too unless its condition says otherwise, so the
      // jobs after macos-smoke would not run for an ad hoc release, where the signing jobs are
      // skipped; !cancelled() rather than always(), so that cancelling a run stops them.
      it("the jobs after macos-smoke still run when the signing jobs are skipped", () => {
        expect(condition(all.get("macos-sign") ?? "")).toMatch(
          /^!cancelled\(\) && .*needs\.macos-build\.result == 'success' && needs\.macos-smoke\.result == 'success'/,
        );
        expect(condition(all.get("macos-publish") ?? "")).toMatch(/^!cancelled\(\) && /);
        expect(condition(all.get("macos-tap") ?? "")).toMatch(
          /^!cancelled\(\) && .*needs\.macos-publish\.result == 'success'/,
        );
      });

      it("macos-smoke checks the Developer ID of Vimma's team, notarisation and Gatekeeper", () => {
        const smoke = all.get("macos-smoke") ?? "";
        const step = smoke.slice(
          smoke.indexOf("- name: Developer ID, notarisation and Gatekeeper"),
        );
        expect(step).toMatch(/^ {8}if: vars\.MACOS_SIGNING == 'developer-id'$/m);
        expect(step).toMatch(/^ {10}EXPECTED_TEAM_ID: \$\{\{ vars\.MACOS_TEAM_ID \}\}$/m);
        expect(runOf(smoke, "Developer ID, notarisation and Gatekeeper").trim()).toBe(
          'tools/package/macos-developer-id-check.sh "$APP"',
        );
        expect(smoke).not.toMatch(/secrets\./);
      });
    });

    it("a macOS failure opens the release-failure issue too", () => {
      const needs = /^ {4}needs:\n((?: {6}- .*\n)+)/m.exec(all.get("failure") ?? "")?.[1] ?? "";
      expect(
        needs
          .split("\n")
          .filter(Boolean)
          .map((n) => n.replace(/^ {6}- /, "")),
      ).toEqual([
        "build",
        "ctl",
        "package",
        "package-sign",
        "packages",
        "mar-sign",
        "mar",
        "sign",
        "publish",
        "macos-ctl",
        "macos-build",
        "macos-unpack",
        "macos-notarise",
        "macos-pack",
        "macos-smoke",
        "macos-sign",
        "macos-publish",
        "macos-tap",
      ]);
    });
  });

  // Spec ship-vimma-ctl: vimma-ctl is built from the commit the browser was built from, with no
  // secret in reach, static so it runs on every distribution the packages support, and every
  // package carries it.
  describe("vimma-ctl", () => {
    it("ctl builds the checked commit's vimma-ctl, static, without the build environment", () => {
      const block = all.get("ctl") ?? "";
      expect(block).toMatch(/^ {4}needs: build$/m);
      expect(block).toMatch(/^ {4}runs-on: ubuntu-24\.04$/m);
      expect(block).not.toMatch(/^ {4}environment:/m);
      expect(block).not.toContain("secrets.");
      expect(block).toMatch(/^ {4}permissions:\n {6}contents: read\n {4}\S/m);
      expect(block).toContain("ref: ${{ needs.build.outputs.sha }}");
      expect(block).toContain("persist-credentials: false");
      const build = runOf(block, "Build vimma-ctl (static, musl)");
      expect(build).toContain("rustup toolchain install");
      expect(build).toContain("rustup target add x86_64-unknown-linux-musl");
      expect(build).toContain("cargo build --release --locked --target x86_64-unknown-linux-musl");
      const check = runOf(block, "Check the binary");
      expect(check).toContain("static-pie linked");
      expect(check).toContain('[ "$version" = "vimma-ctl ${TAG#v} (protocol 2)" ]');
      expect(block).toMatch(/name: ctl\n {10}path: ctl\/\n/);
    });

    // #516: the notices and the SBOM entry come from the toolchain that built the binary, so
    // they are made in the same job, after the binary is checked.
    it("ctl gathers vimma-ctl's notices and SBOM entry from the toolchain that built it", () => {
      const block = all.get("ctl") ?? "";
      const notices = runOf(block, "Notices and SBOM entry for vimma-ctl");
      expect(notices).toContain(
        "node tools/package/ctl-notices.ts --target x86_64-unknown-linux-musl --binary ctl/vimma-ctl \\\n" +
          "  --out ctl/vimma-ctl-licenses --component ctl/vimma-ctl.cdx.json",
      );
      expect(block.indexOf("- name: Check the binary")).toBeLessThan(
        block.indexOf("- name: Notices and SBOM entry for vimma-ctl"),
      );
      expect(block).toContain("uses: actions/setup-node@");
    });

    it("package ships vimma-ctl's notices, lists it in the SBOM and checks both", () => {
      const block = all.get("package") ?? "";
      const pack = runOf(block, "Package");
      expect(pack).toContain("--ctl-licenses ctl/vimma-ctl-licenses");
      expect(pack).toContain("--ctl-component ctl/vimma-ctl.cdx.json");
      expect(pack).toContain('node tools/package/validate-sbom.ts "dist/vimma-$v.cdx.json"');
      expect(block).toMatch(/- name: npm ci\n {8}run: npm ci --ignore-scripts\n/);
      const smoke = runOf(block, "Smoke test the .deb and the AppImage");
      expect(smoke).toContain("test -s /usr/lib/vimma/vimma-ctl-licenses/musl-COPYRIGHT");
      expect(smoke).toContain('case "$listing" in *"vimma/vimma-ctl-licenses/musl-COPYRIGHT"*) ;;');
    });

    it("the Mac vimma-ctl's notices go into the app and the smoke check finds them", () => {
      const ctl = all.get("macos-ctl") ?? "";
      expect(runOf(ctl, "Notices for vimma-ctl")).toContain(
        "node tools/package/ctl-notices.ts --out ctl/vimma-ctl-licenses",
      );
      expect(ctl).toContain("uses: actions/setup-node@");
      expect(all.get("macos-build")).toContain(
        "VIMMA_CTL_LICENSES: ${{ github.workspace }}/ctl/vimma-ctl-licenses",
      );
      expect(runOf(all.get("macos-smoke") ?? "", "Smoke check")).toContain(
        'test -s "$APP/Contents/Resources/vimma-ctl-licenses/rust-std-COPYRIGHT.html"',
      );
    });

    it("package puts vimma-ctl into every package and checks it in each", () => {
      const block = all.get("package") ?? "";
      expect(block).toMatch(/^ {4}needs: \[build, ctl\]$/m);
      expect(block).toMatch(/name: ctl\n {10}path: ctl\n/);
      const pack = runOf(block, "Package");
      expect(pack).toContain("--ctl ctl/vimma-ctl");
      const smoke = runOf(block, "Smoke test the .deb and the AppImage");
      expect(smoke).toContain('[ "$(vimma-ctl --version)" = "$ctl" ]');
      expect(smoke).toContain('case "$listing" in *"vimma/vimma-ctl"*) ;;');
      // a link named vimma-ctl to the AppImage runs the client inside (AppRun, $ARGV0)
      expect(smoke).toContain('ln -s "$appimage" "$RUNNER_TEMP/bin/vimma-ctl"');
      expect(smoke).toContain(
        '[ "$(APPIMAGE_EXTRACT_AND_RUN=1 "$RUNNER_TEMP/bin/vimma-ctl" --version)" = "$ctl" ]',
      );
    });

    it("macos-ctl builds vimma-ctl on a Mac from the commit it checked, like build", () => {
      const block = all.get("macos-ctl") ?? "";
      expect(condition(block)).toContain("vars.MACOS_RELEASE_ENABLED == 'true'");
      expect(block).toMatch(/^ {4}runs-on: macos-15$/m);
      expect(block).not.toMatch(/^ {4}environment:/m);
      expect(block).not.toContain("secrets.");
      expect(runOf(block, "Check the tag's form")).toBe(
        runOf(all.get("build") ?? "", "Check the tag's form"),
      );
      expect(runOf(block, "The tag is on main")).toBe(
        runOf(all.get("build") ?? "", "The tag is on main"),
      );
      expect(block).toContain("ref: ${{ steps.tag.outputs.sha }}");
      expect(block).toMatch(/^ {4}outputs:\n {6}sha: \$\{\{ steps\.tag\.outputs\.sha \}\}$/m);
      const build = runOf(block, "Build vimma-ctl");
      expect(build).toContain("cargo build --release --locked");
      const check = runOf(block, "Check the binary");
      expect(check).toContain("lipo -archs");
      expect(check).toContain('[ "$version" = "vimma-ctl ${TAG#v} (protocol 2)" ]');
    });

    it("macos-build signs the Mac vimma-ctl into the app, from the same commit", () => {
      const block = all.get("macos-build") ?? "";
      expect(block).toMatch(/^ {4}needs: macos-ctl$/m);
      expect(runOf(block, "vimma-ctl comes from the same commit")).toContain(
        '[ "$CTL_SHA" = "$SHA" ]',
      );
      expect(block).toMatch(/name: macos-ctl\n {10}path: ctl\n/);
      expect(block).toContain("VIMMA_CTL: ${{ github.workspace }}/ctl/vimma-ctl");
    });

    it("macos-smoke runs the app's vimma-ctl", () => {
      const smoke = runOf(all.get("macos-smoke") ?? "", "Smoke check");
      expect(smoke).toContain('ctl=$("$APP/Contents/MacOS/vimma-ctl" --version)');
      expect(smoke).toContain('[ "$ctl" = "vimma-ctl ${TAG#v} (protocol 2)" ]');
    });
  });

  it("the failure issue tells how to re-run the same tag", () => {
    expect(all.get("failure")).toContain("gh workflow run release.yml -f tag=$TAG");
  });

  // Arch users install from the release with only the PKGBUILD (spec m6-packaging, "Arch Linux
  // without the AUR"): it is an asset like the others, so SHA256SUMS and a cosign bundle cover it.
  it("signs and uploads the PKGBUILD and SRCINFO with the other assets", () => {
    const sign = all.get("sign") ?? "";
    const publish = all.get("publish") ?? "";
    expect(sign).toMatch(
      /for f in dist\/vimma\* dist\/PKGBUILD dist\/SRCINFO dist\/SHA256SUMS; do/,
    );
    expect(publish).toMatch(
      /gh release upload "\$TAG" dist\/vimma\* dist\/PKGBUILD\* dist\/SRCINFO\* dist\/SHA256SUMS\* /,
    );
  });

  it("builds and installs the release PKGBUILD on Arch Linux before anything is signed", () => {
    const pkg = all.get("package") ?? "";
    expect(pkg).toContain("tools/package/arch-smoke.sh");
  });

  // The host serves on ARCH_SMOKE_PORT; the container must rewrite the PKGBUILD to the same port.
  it("passes the smoke test's port into its container", () => {
    const script = readFileSync(new URL("../arch-smoke.sh", import.meta.url), "utf8");
    expect(script).toContain('"$engine" run --rm --network host -e ARCH_SMOKE_PORT="$PORT"');
    expect(script).not.toMatch(/-e PORT=/);
  });

  // Spec package-repositories, decisions 3, 9, 10 and 16: the pacman repository's package, and
  // the package key's signatures on it and on the .rpm, made before SHA256SUMS, the MAR's line
  // and the cosign bundles, and only while PACKAGE_REPOS_ENABLED is `true`.
  describe("the pacman package and the package signatures", () => {
    const ENABLED = "vars.PACKAGE_REPOS_ENABLED == 'true'";
    const GUARD =
      "vars.RELEASE_ENABLED == 'true' && github.repository == 'vimma-browser/vimma' && " +
      "github.ref == 'refs/heads/main'";
    const PACKAGES_DONE =
      "(needs.packages.result == 'success' || (needs.packages.result == 'skipped' && vars.PACKAGE_REPOS_ENABLED != 'true'))";
    const MAR_DONE =
      "(needs.mar.result == 'success' || (needs.mar.result == 'skipped' && vars.UPDATES_ENABLED != 'true'))";
    const job = (id: string) => all.get(id) ?? "";
    /** The artifact names a job downloads, in order. */
    const downloads = (block: string) =>
      [
        ...block.matchAll(
          /uses: actions\/download-artifact@\S+.*\n(?: {8}.*\n)*? {10}name: (\S+)\n/g,
        ),
      ].map((m) => m[1]);
    /**
     * The flags GitHub runs a job's `run:` steps with: `shell: bash` gives
     * `bash --noprofile --norc -eo pipefail {0}`, and no shell gives `bash -e {0}`.
     */
    const githubShell = (block: string) =>
      /^ {4}defaults:\n {6}run:\n {8}shell: bash$/m.test(block)
        ? ["--noprofile", "--norc", "-eo", "pipefail"]
        : ["-e"];
    /** A step's own `if:` line, whole. */
    const stepIf = (block: string, marker: string) => {
      const at = block.indexOf(marker);
      expect(at, marker).toBeGreaterThan(-1);
      return /^ {8}if: (.*)$/m.exec(block.slice(at, block.indexOf("\n      - ", at + 1)))?.[1];
    };

    it("release.yml calls update-publish.yml's package-sign", () => {
      const block = job("package-sign");
      expect(block).toMatch(/^ {4}needs: package$/m);
      expect(condition(block)).toBe(`${GUARD} && ${ENABLED} && needs.package.outputs.pacman != ''`);
      expect(block).toMatch(/^ {4}uses: \.\/\.github\/workflows\/update-publish\.yml$/m);
      expect(block).toMatch(/^ {4}with:\n {6}packages: true\n/m);
      expect(block).not.toMatch(/secrets|environment:/);
      // The same ceiling as mar-sign's (tools/update/test/pipeline-workflows.test.ts).
      const perms = (b: string) => /^ {4}permissions:\n((?: {6}.*\n)+)/m.exec(b)?.[1] ?? "";
      expect(perms(block).replace(/#.*$/gm, "")).toBe(perms(job("mar-sign")).replace(/#.*$/gm, ""));
    });

    it("package builds the pacman package from pacman/PKGBUILD and installs it with pacman -U", () => {
      const pkg = job("package");
      expect(pkg).toContain("pacman: ${{ steps.pacman.outputs.pkg }}");
      const step = pkg.slice(
        pkg.indexOf("- name: Build the pacman package and install it on Arch Linux"),
      );
      expect(step).toMatch(/^ {8}id: pacman\n {8}if: vars\.PACKAGE_REPOS_ENABLED == 'true'\n/m);
      const run = runOf(pkg, "Build the pacman package and install it on Arch Linux");
      expect(run).toContain(
        'tools/package/arch-smoke.sh --pacman dist "$(node tools/release/version-line.ts)" packages-unsigned',
      );
      expect(run).toContain('pkg="vimma-bin-${TAG#v}-1-x86_64.pkg.tar.zst"');
      expect(run).toContain(
        'cp "dist/vimma-${TAG#v}-1.x86_64.rpm" dist/SHA256SUMS packages-unsigned/',
      );
      // After the PKGBUILD's own smoke test, before the release artifact.
      expect(pkg.indexOf("Smoke test the PKGBUILD on Arch Linux")).toBeLessThan(
        pkg.indexOf("Build the pacman package"),
      );
      expect(pkg.indexOf("name: packages-unsigned")).toBeLessThan(pkg.indexOf("name: release\n"));
      const smoke = readFileSync(new URL("../arch-smoke.sh", import.meta.url), "utf8");
      expect(smoke).toContain('install -o builder -m 644 /dist/pacman/PKGBUILD "$build/PKGBUILD"');
      expect(smoke).toContain('pacman -U --noconfirm "$pkg"');
      expect(smoke).toContain('check_installed "$2" pacman "$3"');
      expect(smoke).toMatch(/DLAGENTS=\('file::\/usr\/bin\/false' .*'https::\/usr\/bin\/false'/);
    });

    // A run re-run after PACKAGE_REPOS_ENABLED was unset skips packages but keeps package's
    // artifacts, and sign and publish take dist/vimma*: an unsigned pacman package in the release
    // artifact would ship without its signature or a SHA256SUMS line.
    it("the release artifact never holds a pacman package", () => {
      const pkg = job("package");
      const run = runOf(pkg, "Build the pacman package and install it on Arch Linux");
      expect(run).not.toMatch(/dist\/\$pkg|dist\/vimma-bin/);
      // arch-smoke.sh copies the package to the directory it is given, never into dist-dir.
      const smoke = readFileSync(new URL("../arch-smoke.sh", import.meta.url), "utf8");
      expect(smoke).toContain('cp "$out/$pkg" "$pkg_dir/$pkg"');
      expect(smoke).not.toMatch(/"\$dist\/\$pkg"/);
      // And a guard just before the upload refuses one, whatever put it there.
      const guard = "No pacman package in the release artifact";
      expect(stepIf(pkg, `- name: ${guard}`)).toBeUndefined();
      const after = pkg.slice(pkg.indexOf(`- name: ${guard}`));
      expect(after.indexOf("name: release\n")).toBeGreaterThan(-1);
      expect(after.slice(0, after.indexOf("name: release\n"))).not.toMatch(/- name: (?!No pacman)/);
      const attempt = (files: string[]) => {
        const dir = tempDir("vimma-release-artifact-");
        mkdirSync(join(dir, "dist"));
        for (const f of files) writeFileSync(join(dir, "dist", f), "x");
        return spawnSync("bash", [...githubShell(pkg), "-c", runOf(pkg, guard)], {
          cwd: dir,
          encoding: "utf8",
        }).status;
      };
      expect(attempt(["vimma-0.3.1-1.x86_64.rpm", "SHA256SUMS"])).toBe(0);
      expect(attempt(["vimma-bin-0.3.1-1-x86_64.pkg.tar.zst"])).not.toBe(0);
      expect(attempt(["vimma-bin-0.3.1-1-x86_64.pkg.tar.zst.sig"])).not.toBe(0);
    });

    it("signs the .rpm and the pacman package before mar and sign", () => {
      const block = job("packages");
      expect(block).toMatch(/^ {4}needs: \[build, package, package-sign\]$/m);
      expect(condition(block)).toBe(
        `always() && ${GUARD} && ${ENABLED} && needs.package.result == 'success'`,
      );
      expect(block).not.toMatch(/environment:|secrets\.|id-token/);
      expect(githubShell(block)).toContain("pipefail");
      expect(block).toContain("PACKAGE_SIGN: ${{ needs.package-sign.result }}");
      const signedRun = runOf(block, "The packages were signed");
      for (const [result, status] of [
        ["success", 0],
        ["skipped", 1],
        ["failure", 1],
      ] as const) {
        const r = spawnSync("bash", [...githubShell(block), "-c", signedRun], {
          env: { ...process.env, PACKAGE_SIGN: result },
        });
        expect(r.status, result).toBe(status);
      }
      expect(runOf(block, "Check the signed packages")).toContain(
        'tools/package/check-signed-packages.sh "$TAG" dist unsigned signed "$CERT"',
      );
      expect(block).toContain("CERT: configs/package-signing/vimma-packages.asc");
      expect(downloads(block)).toEqual(["release", "packages-unsigned", "packages-signed"]);
      expect(block).toContain("name: release-packages\n");
      // mar's SHA256SUMS, cosign's bundles and the upload all build on release-packages.
      expect(job("mar")).toMatch(/^ {4}needs: \[build, package, packages, mar-sign\]$/m);
      expect(job("sign")).toMatch(/^ {4}needs: \[package, packages, mar\]$/m);
      expect(job("publish")).toMatch(/^ {4}needs: \[build, package, packages, mar, sign\]$/m);
      expect(downloads(job("mar")).slice(0, 2)).toEqual(["release", "release-packages"]);
      expect(downloads(job("sign"))).toEqual(["release", "release-packages", "release-mar"]);
      expect(downloads(job("publish"))).toEqual([
        "release",
        "release-packages",
        "release-mar",
        "signatures",
      ]);
      for (const id of ["mar", "sign", "publish"]) {
        const at = job(id).indexOf("name: release-packages\n");
        const step = job(id).slice(job(id).lastIndexOf("- uses:", at), at);
        expect(/^ {8}if: (.*)$/m.exec(step)?.[1], id).toBe("needs.packages.result == 'success'");
      }
      const failure = /^ {4}needs:\n((?: {6}- .*\n)+)/m.exec(job("failure"))?.[1] ?? "";
      expect(failure).toContain("      - package-sign\n");
      expect(failure).toContain("      - packages\n");
    });

    it("the pacman package is in SHA256SUMS and gets a cosign bundle", () => {
      const block = job("packages");
      const run = runOf(block, "Add the signed packages to SHA256SUMS");
      const dir = tempDir("vimma-packages-sums-");
      const rpm = "vimma-0.3.1-1.x86_64.rpm";
      const pkg = "vimma-bin-0.3.1-1-x86_64.pkg.tar.zst";
      const sum = (c: string) => createHash("sha256").update(c).digest("hex");
      for (const d of ["dist", "unsigned", "signed"]) mkdirSync(join(dir, d));
      writeFileSync(join(dir, "dist", rpm), "unsigned");
      writeFileSync(join(dir, "dist", "SHA256SUMS"), `${sum("unsigned")}  ${rpm}\n`);
      writeFileSync(join(dir, "unsigned", rpm), "unsigned");
      writeFileSync(join(dir, "unsigned", pkg), "pacman");
      writeFileSync(join(dir, "unsigned", "SHA256SUMS"), `${sum("unsigned")}  ${rpm}\n`);
      writeFileSync(join(dir, "signed", rpm), "signed");
      writeFileSync(join(dir, "signed", `${pkg}.sig`), "sig");
      const sums = [
        `${sum("signed")}  ${rpm}\n`,
        `${sum("pacman")}  ${pkg}\n`,
        `${sum("sig")}  ${pkg}.sig\n`,
      ].join("");
      writeFileSync(join(dir, "signed", "SHA256SUMS"), sums);
      const r = spawnSync("bash", [...githubShell(block), "-c", run], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, TAG: "v0.3.1" },
      });
      expect(r.status, r.stderr).toBe(0);
      expect(readFileSync(join(dir, "dist", "SHA256SUMS"), "utf8")).toBe(sums);
      expect(readFileSync(join(dir, "dist", rpm), "utf8")).toBe("signed");
      // The pacman package joins dist/ here, from packages-unsigned, after its signature check.
      expect(readFileSync(join(dir, "dist", pkg), "utf8")).toBe("pacman");
      expect(readdirSync(join(dir, "release-packages")).sort()).toEqual(
        ["SHA256SUMS", pkg, `${pkg}.sig`, rpm].sort(),
      );
      // dist/vimma* takes in both pacman files for cosign and the upload.
      expect(runOf(job("sign"), "Sign every asset")).toContain("for f in dist/vimma* ");
      expect(job("publish")).toContain('gh release upload "$TAG" dist/vimma* ');
      for (const f of [pkg, `${pkg}.sig`]) expect(f.startsWith("vimma")).toBe(true);
    });

    it("nothing is signed while PACKAGE_REPOS_ENABLED is not true", () => {
      expect(condition(job("package-sign"))).toBe(
        `${GUARD} && ${ENABLED} && needs.package.outputs.pacman != ''`,
      );
      expect(condition(job("packages"))).toBe(
        `always() && ${GUARD} && ${ENABLED} && needs.package.result == 'success'`,
      );
      const pkg = job("package");
      expect(stepIf(pkg, "- name: Build the pacman package")).toBe(ENABLED);
      const upload = pkg.slice(0, pkg.indexOf("name: packages-unsigned"));
      expect(stepIf(upload, upload.slice(upload.lastIndexOf("- uses:")))).toBe(ENABLED);
      // Off, the jobs after it run as before: packages skipped stands for done.
      expect(condition(job("mar"))).toBe(
        `always() && ${GUARD} && vars.UPDATES_ENABLED == 'true' && ` +
          `needs.package.result == 'success' && ${PACKAGES_DONE}`,
      );
      expect(condition(job("sign"))).toBe(
        `always() && ${GUARD} && vars.SIGNING_ENABLED == 'true' && ` +
          `needs.package.result == 'success' && ${PACKAGES_DONE} && ${MAR_DONE}`,
      );
      expect(condition(job("publish"))).toBe(
        `always() && ${GUARD} && needs.package.result == 'success' && ${PACKAGES_DONE} && ` +
          `${MAR_DONE} && (needs.sign.result == 'success' || needs.sign.result == 'skipped')`,
      );
      const called = readFileSync(
        new URL("../../../.github/workflows/update-publish.yml", import.meta.url),
        "utf8",
      );
      const sign = called.slice(called.indexOf("\n  package-sign:\n"));
      expect(condition(sign)).toBe(
        "inputs.packages && !inputs.mar && github.repository == 'vimma-browser/vimma' && " +
          `github.ref == 'refs/heads/main' && ${ENABLED} && ` +
          "github.workflow_ref == 'vimma-browser/vimma/.github/workflows/release.yml@refs/heads/main'",
      );
    });
  });

  // #516: package.ts refuses vimma-ctl without its notices, so the pull-request stub brings
  // every file it requires, and the installed package must carry them.
  it.each(["arch-smoke.sh", "rpm-smoke.sh"])(
    "%s packages its stub with vimma-ctl's notices",
    (name) => {
      const script = readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
      const stub = script.slice(script.indexOf('if [ "${1:-}" = "--stub" ]; then'));
      expect(stub).toMatch(/package\.ts" .*--ctl-licenses "\$work\/vimma-ctl-licenses"/s);
      for (const file of CTL_LICENSE_FILES)
        expect(stub, file).toContain(`vimma-ctl-licenses/${file}`);
      const lib = name === "arch-smoke.sh" ? "/opt/vimma" : "/usr/lib/vimma";
      expect(script).toContain(`test -s ${lib}/vimma-ctl-licenses/musl-COPYRIGHT`);
    },
  );
});

// Spec nix-package, decisions 3, 9 and 13: the package job writes the Nix package as the release
// asset vimma.nix, only while NIX_RELEASE_ENABLED is `true`; no job of release.yml runs Nix; and
// pkgbuild.yml builds a stub tarball's package with Nix on pull requests only.
describe("the Nix package", () => {
  const pkg = jobs().get("package") ?? "";
  const packageStep = runOf(pkg, "Package");

  it("package writes vimma.nix and lists it in SHA256SUMS before the sign job runs", () => {
    // package.ts writes vimma.nix beside the tarball and lists it in SHA256SUMS (package.test.ts).
    expect(packageStep).toMatch(
      /node tools\/package\/package\.ts [^]*\$\{nix\[@\]\+"\$\{nix\[@\]\}"\}\n/,
    );
    expect(packageStep).toContain("(cd dist && sha256sum -c SHA256SUMS)");
    expect(pkg).toMatch(/^ {6}BUILD_SHA: \$\{\{ needs\.build\.outputs\.sha \}\}$/m);
    // sign gives every dist/vimma* file a cosign bundle, and publish uploads them all.
    expect(jobs().get("sign")).toMatch(/for f in dist\/vimma\* /);
    expect(jobs().get("publish")).toMatch(/gh release upload "\$TAG" dist\/vimma\* /);
    expect(jobs().get("sign")).toMatch(/^ {4}needs: \[package, /m);
  });

  it("package writes vimma.nix only while NIX_RELEASE_ENABLED is true", () => {
    expect(pkg).toMatch(/^ {6}NIX_RELEASE_ENABLED: \$\{\{ vars\.NIX_RELEASE_ENABLED \}\}$/m);
    const lines = packageStep.split("\n").filter((l) => /^(?:nix=|.*NIX_RELEASE_ENABLED)/.test(l));
    expect(lines).toHaveLength(2);
    // The step's own expansion of the array, run as the step runs it: under bash 3.2, macOS's
    // bash, set -u counts an empty "${nix[@]}" as unbound.
    const expansion = /--runtime \S+ (\S*nix\[@\]\S*)\n/.exec(packageStep)?.[1] ?? "";
    expect(expansion).not.toBe("");
    const args = (enabled: string) =>
      execFileSync("bash", ["-euc", `${lines.join("\n")}\nprintf '%s\\n' x ${expansion}`], {
        encoding: "utf8",
        env: { ...process.env, NIX_RELEASE_ENABLED: enabled, BUILD_SHA: "a".repeat(40) },
      });
    expect(args("true")).toBe(`x\n--nix-commit\n${"a".repeat(40)}\n`);
    for (const off of ["", "false", "TRUE", "1"]) expect(args(off), off).toBe("x\n");
  });

  it("no job of release.yml installs or runs Nix", () => {
    expect(text).not.toMatch(/install-nix\.sh|nix-smoke\.sh|nix-build|nix-store|nix-instantiate/);
  });

  describe("pkgbuild.yml's check of the Nix package", () => {
    const workflow = readFileSync(
      new URL("../../../.github/workflows/pkgbuild.yml", import.meta.url),
      "utf8",
    );
    const body = workflow.slice(workflow.indexOf("\njobs:\n") + 7);
    const parts = body.split(/^ {2}([a-z][a-z0-9-]*):\n/m).slice(1);
    const nix = parts[parts.indexOf("nix") + 1] ?? "";

    it("builds a stub tarball's package with the pinned Nix and runs the smoke test", () => {
      expect(parts).toContain("nix");
      expect(nix).toMatch(/^ {4}runs-on: ubuntu-24\.04$/m);
      expect(nix).toMatch(/^ {4}timeout-minutes: \d+$/m);
      expect(nix).toMatch(/^ {8}run: tools\/package\/install-nix\.sh$/m);
      expect(nix).toMatch(/^ {8}run: tools\/package\/nix-smoke\.sh --stub$/m);
      expect(nix).toContain("persist-credentials: false");
    });

    it("the pull-request check of the Nix package reads no repository variable", () => {
      expect(workflow).not.toMatch(/\bvars\./);
    });

    it("the pull-request check of the Nix package runs on pull requests only, not on a push", () => {
      expect(nix).toMatch(/^ {4}if: github\.event_name == 'pull_request'$/m);
      expect(nix).not.toMatch(/^ {4}needs:/m);
      expect(triggersOf(workflow)).toMatch(
        /^ {2}pull_request:\n {4}paths:\n(?: {6}- .*\n)*? {6}- tools\/package\/\*\*\n/m,
      );
    });

    it("restores and saves no Actions cache, and holds a read-only token", () => {
      expect(nix).not.toMatch(/actions\/cache|^\s+cache:/m);
      expect(nix).toContain("package-manager-cache: false");
      expect(nix).not.toMatch(/^ {4}permissions:/m);
      expect(workflow).toMatch(/^permissions:\n {2}contents: read\n/m);
      expect(nix).not.toMatch(/secrets\.|environment:/);
    });
  });
});

// #855: Firefox's GNOME shell service finds its own desktop entry only when the entry's Exec
// program is the launcher's exact path, so each install is checked for it as installed.
it.each([
  ["arch-smoke.sh", "/opt/vimma"],
  ["rpm-smoke.sh", "/usr/lib/vimma"],
])("%s checks that the installed desktop entry runs %s/vimma-open by its path", (name, lib) => {
  const script = readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
  expect(script).toContain(
    `grep -qx 'Exec=${lib}/vimma-open %u' /usr/share/applications/vimma-vimma.desktop`,
  );
});

it("release.yml checks that the installed .deb's desktop entry runs /usr/lib/vimma/vimma-open", () => {
  const smoke = runOf(jobs().get("package") ?? "", "Smoke test the .deb and the AppImage");
  expect(smoke).toContain(
    "grep -qx 'Exec=/usr/lib/vimma/vimma-open %u' /usr/share/applications/vimma-vimma.desktop",
  );
});

// aur.yml: pushes vimma-bin to the AUR, which is public at once, so only for a published
// release. Its only source is the published release's own files.
describe("aur.yml", () => {
  const file = readFileSync(new URL("../../../.github/workflows/aur.yml", import.meta.url), "utf8");
  const all = new Map();
  {
    const body = file.slice(file.indexOf("\njobs:\n") + 7);
    const parts = body.split(/^ {2}([a-z][a-z0-9-]*):\n/m).slice(1);
    for (let i = 0; i < parts.length; i += 2) all.set(parts[i] ?? "", parts[i + 1] ?? "");
  }
  const job = (id: string) => (all.get(id) ?? "") as string;

  it("has the aur job and its failure report", () => {
    expect([...all.keys()]).toEqual(["aur", "failure"]);
    expect(job("failure")).toMatch(/^ {4}needs: aur$/m);
  });

  it("runs when a release is published, or by hand with a tag; never for a draft", () => {
    const on = triggersOf(file);
    expect(on).toMatch(/^ {2}release:\n {4}types: \[published\]\n/m);
    expect(on).toMatch(/^ {2}workflow_dispatch:\n {4}inputs:\n {6}tag:\n/m);
    expect(on).not.toMatch(/pull_request|push:|created|prereleased/);
    expect(file).toMatch(/^permissions: \{\}$/m);
  });

  it.each(["aur", "failure"])(
    "job %s runs only when enabled, here, for a release or main",
    (id) => {
      expect(condition(job(id))).toContain(
        "vars.RELEASE_ENABLED == 'true' && github.repository == 'vimma-browser/vimma' && " +
          "(github.event_name == 'release' || github.ref == 'refs/heads/main')",
      );
    },
  );

  // releases/download/<tag>/ serves a published release's assets only: a draft's are a 404, so
  // the job cannot push a draft's PKGBUILD even when started by hand for its tag.
  it("takes the PKGBUILD from the published release only, with no GitHub token", () => {
    const aur = job("aur");
    expect(aur).toMatch(/^ {4}permissions: \{\}$/m);
    expect(aur).not.toMatch(/github\.token|GH_TOKEN|gh release|gh api|actions\/checkout/);
    const fetch = runOf(aur, "Download the published release's PKGBUILD");
    expect(fetch).toContain('base="https://github.com/$GITHUB_REPOSITORY/releases/download/$TAG"');
    expect(fetch).toMatch(/curl -fsSL/);
    expect(fetch).toMatch(/grep -E ' {2}\(PKGBUILD\|SRCINFO\)\$' SHA256SUMS/);
    expect(fetch).toContain("sha256sum -c -");
    // a signed SHA256SUMS is not bound to its tag: the PKGBUILD must be this release's version
    expect(fetch).toContain('grep -qx "pkgver=${TAG#v}" PKGBUILD');
  });

  // An environment limited to main and v* tags holds the AUR key, so a workflow on another
  // branch cannot read it.
  it("takes the AUR key from the aur environment", () => {
    expect(job("aur")).toMatch(/^ {4}environment: aur$/m);
    expect(job("failure")).not.toContain("environment:");
  });

  it("checks the release's signature against the documented identity when signing is on", () => {
    const aur = job("aur");
    expect(aur).toContain(`--certificate-identity-regexp '${IDENTITY_REGEXP}'`);
    expect(aur).toContain("--certificate-oidc-issuer https://token.actions.githubusercontent.com");
    expect(aur).toMatch(/if: env\.AUR_KEY_SET == 'true' && vars\.SIGNING_ENABLED == 'true'/);
  });

  it("checks the tag's form before anything is fetched", () => {
    const aur = job("aur");
    expect(aur).toContain("grep -Eqx 'v[0-9]+\\.[0-9]+\\.[0-9]+'");
    expect(aur.indexOf("Check the tag's form")).toBeLessThan(aur.indexOf("curl -fsSL"));
  });

  it("the AUR key reaches only the push step", () => {
    expect(file.match(/secrets\.AUR_SSH_KEY/g)).toHaveLength(2);
    expect(job("aur")).toMatch(/^ {6}AUR_KEY_SET: \$\{\{ secrets\.AUR_SSH_KEY != '' \}\}$/m);
    const push = job("aur").slice(job("aur").indexOf("- name: Push vimma-bin"));
    expect(push).toMatch(/^ {10}AUR_SSH_KEY: \$\{\{ secrets\.AUR_SSH_KEY \}\}$/m);
  });

  it("pushes only the PKGBUILD and .SRCINFO to the AUR, removing the old source files", () => {
    const aur = job("aur");
    expect(aur).toContain("cp aur-files/PKGBUILD aur-files/.SRCINFO aur/");
    expect(aur).toContain(
      "git rm -q --ignore-unmatch vimma.desktop vimma-vimma.desktop vimma-open",
    );
    expect(aur).toContain("git add PKGBUILD .SRCINFO\n");
  });

  describe("the AUR variant step", () => {
    const input = {
      version: "0.1.2",
      maintainer: "A Maintainer <a@example.org>",
      repo: "vimma-browser/vimma",
      tarballSha256: "0".repeat(64),
      desktop: "[Desktop Entry]\nName=Vimma\n",
      desktopId: "vimma-vimma",
      launcher: '#!/bin/sh\nexec vimma "$@"\n',
    };
    const release: "pkgbuild-release" = "pkgbuild-release";
    const variant = (pkg: string) => {
      const dir = mkdtempSync(join(tmpdir(), "aur-variant-"));
      try {
        writeFileSync(join(dir, "PKGBUILD"), pkg);
        writeFileSync(join(dir, "SRCINFO"), srcinfo({ ...input, installSource: release }));
        execFileSync("bash", ["-e", "-c", runOf(job("aur"), "Make the AUR variant")], {
          cwd: dir,
          stdio: "pipe",
        });
        return {
          pkgbuild: readFileSync(join(dir, "aur-files/PKGBUILD"), "utf8"),
          srcinfo: readFileSync(join(dir, "aur-files/.SRCINFO"), "utf8"),
        };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    it("turns the release's PKGBUILD into the one package.ts writes for the AUR", () => {
      const out = variant(pkgbuild({ ...input, installSource: release }));
      expect(out.pkgbuild).toBe(pkgbuild({ ...input, installSource: "aur" }));
      expect(out.srcinfo).toBe(srcinfo({ ...input, installSource: "aur" }));
    });

    it("fails on a PKGBUILD without exactly one install-source line", () => {
      const aurAlready = pkgbuild({ ...input, installSource: "aur" });
      expect(() => variant(aurAlready)).toThrow();
      const twice = pkgbuild({ ...input, installSource: release }).replace(
        "pkgrel=1\n",
        "pkgrel=1\n# vimma-package=pkgbuild-release\n",
      );
      expect(() => variant(twice)).toThrow();
    });
  });

  it("the failure issue tells how to re-run the AUR push", () => {
    expect(job("failure")).toContain("gh workflow run aur.yml -f tag=$TAG");
    expect(job("failure")).toMatch(/^ {6}issues: write/m);
  });
});

// homebrew.yml: pushes the Homebrew cask to vimma-browser/homebrew-tap, which Homebrew users read
// at once, so only for a published release, as aur.yml does for the AUR (spec macos-homebrew,
// decisions 9 and 10). Its only source is the published release's own files.
describe("homebrew.yml", () => {
  const file = readFileSync(
    new URL("../../../.github/workflows/homebrew.yml", import.meta.url),
    "utf8",
  );
  const all = new Map();
  {
    const body = file.slice(file.indexOf("\njobs:\n") + 7);
    const parts = body.split(/^ {2}([a-z][a-z0-9-]*):\n/m).slice(1);
    for (let i = 0; i < parts.length; i += 2) all.set(parts[i] ?? "", parts[i + 1] ?? "");
  }
  const job = (id: string) => (all.get(id) ?? "") as string;
  const FETCH = "Download the published release's cask";

  it("has the start job, the homebrew job and its failure report", () => {
    expect([...all.keys()]).toEqual(["start", "homebrew", "failure"]);
    expect(job("failure")).toMatch(/^ {4}needs: \[start, homebrew\]$/m);
  });

  // `released`, as update-publish.yml: a release published as a full release, or a pre-release
  // promoted to one; never a pre-release, which the tap's users must not be offered.
  it("runs when a release is published, or by dispatch with a tag; never on a push or a PR", () => {
    const on = triggersOf(file);
    expect(on).toMatch(
      /^on:\n {2}release:\n {4}types: \[released\]\n {2}workflow_dispatch:\n {4}inputs:\n {6}tag:\n/m,
    );
    expect(on).not.toMatch(/pull_request|push:|schedule:|workflow_run:|repository_dispatch/);
    expect(file).toMatch(
      /^env:\n {2}TAG: \$\{\{ github\.event\.release\.tag_name \|\| inputs\.tag \}\}$/m,
    );
    expect(file).toMatch(/^permissions: \{\}$/m);
  });

  // A release event's ref is its tag, and anyone with write access can create a tag on an
  // unmerged commit with an edited copy of this file: the release event's run only starts main's
  // copy, and only main's copy may reach the homebrew environment's key
  // (docs/security/14-build-and-release-supply-chain.md, B6 and B11). The event is read only in the
  // jobs' conditions, the env and the concurrency group.
  it("reads the release event nowhere but the start condition, TAG and the concurrency group", () => {
    const outside = file
      .replace(/^ {2}TAG: .*$/m, "")
      .replace(/^ {2}group: .*$/m, "")
      .replace(/^ {4}if: github\.event_name == 'release' && .*$/m, "")
      .replace(/^ {6}github\.event_name == 'workflow_dispatch' &&$/m, "")
      .replace(
        /^ {6}\(github\.event_name == 'release' \|\| github\.ref == 'refs\/heads\/main'\) &&$/m,
        "",
      );
    expect(outside).not.toMatch(/github\.event|GITHUB_EVENT|event_name/);
  });

  it("the homebrew job runs only by dispatch, when the macOS release is enabled, here, from main", () => {
    const cond = condition(job("homebrew"));
    expect(cond).toBe(
      "github.event_name == 'workflow_dispatch' && " +
        "vars.RELEASE_ENABLED == 'true' && github.repository == 'vimma-browser/vimma' && " +
        "github.ref == 'refs/heads/main' && vars.MACOS_RELEASE_ENABLED == 'true'",
    );
  });

  // A start that fails (a malformed tag, a dispatch GitHub refuses) leaves the tap stale, as
  // 0.1.9 and 0.1.10 were left; so it is reported as a failed push is, by the same job, as
  // update-publish.yml reports its start. On the release event that job runs the tag's copy, and
  // holds only issues: write.
  it("the failure report covers start and the push, when the macOS release is enabled, here", () => {
    expect(condition(job("failure"))).toBe(
      "failure() && vars.RELEASE_ENABLED == 'true' && " +
        "github.repository == 'vimma-browser/vimma' && " +
        "(github.event_name == 'release' || github.ref == 'refs/heads/main') && " +
        "vars.MACOS_RELEASE_ENABLED == 'true'",
    );
    expect(job("failure")).toMatch(/^ {4}permissions:\n {6}issues: write(?: #.*)?\n {4}[a-z]/m);
    expect(job("failure")).not.toMatch(/environment:|secrets\.|actions\/checkout|node |npm /);
  });

  // The release event's run executes this file as the tag has it; its one job may start a
  // workflow and nothing else: no environment, no secret, no repository code.
  it("a published release only starts the tap push on main", () => {
    const start = job("start");
    expect(condition(start)).toBe(
      "github.event_name == 'release' && github.repository == 'vimma-browser/vimma'",
    );
    expect(start).toMatch(
      /^ {4}permissions:\n {6}actions: write(?: #.*)?\n {6}contents: read(?: #.*)?\n {4}[a-z]/m,
    );
    expect(start).not.toMatch(/environment:|secrets\.|actions\/checkout|setup-node|node |npm /);
    const run = runOf(start, "Start the tap push on main");
    expect(run).toContain("[[ $TAG =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+$ ]]");
    expect(run).toContain('"https://api.github.com/repos/$GITHUB_REPOSITORY/releases/tags/$TAG"');
    expect(run).toContain('if [ "$code" = 200 ] && jq -e --arg f "vimma.rb" \\');
    expect(run).toContain(
      'gh workflow run homebrew.yml --repo "$GITHUB_REPOSITORY" --ref main -f tag="$TAG"',
    );
    expect(run.indexOf("=~")).toBeLessThan(run.indexOf("curl"));
    expect(run.indexOf("curl")).toBeLessThan(run.indexOf("gh workflow run"));
  });

  /**
   * Runs the start step with stub `curl` and `gh`; curl answers the release API with a published
   * release that has vimma.rb when `cask` is true and lacks it otherwise, and gh logs its arguments.
   */
  const startWith = ({
    tag = "v0.1.11",
    cask = true,
    release = "true",
    macos = "true",
  }: {
    tag?: string;
    cask?: boolean;
    release?: string;
    macos?: string;
  }) => {
    const dir = mkdtempSync(join(tmpdir(), "homebrew-start-"));
    try {
      execFileSync("mkdir", ["-p", join(dir, "bin")]);
      const log = join(dir, "log");
      writeFileSync(log, "");
      const body = JSON.stringify({
        draft: false,
        assets: [{ name: cask ? "vimma.rb" : "SHA256SUMS", state: "uploaded" }],
      });
      writeFileSync(join(dir, "body.json"), body);
      // curl ... -o <file> -w '%{http_code}' <url>: logs, writes the release, prints 200
      writeFileSync(
        join(dir, "bin", "curl"),
        `#!/bin/sh\necho "curl $*" >> "${log}"\n` +
          `while [ $# -gt 0 ]; do [ "$1" = -o ] && cp "${join(dir, "body.json")}" "$2"; shift; done\n` +
          "printf 200\n",
        { mode: 0o755 },
      );
      writeFileSync(join(dir, "bin", "gh"), `#!/bin/sh\necho "gh $*" >> "${log}"\n`, {
        mode: 0o755,
      });
      const result = spawnSync(
        "bash",
        ["-e", "-c", runOf(job("start"), "Start the tap push on main")],
        {
          cwd: dir,
          encoding: "utf8",
          env: {
            PATH: `${join(dir, "bin")}:${process.env.PATH}`,
            TAG: tag,
            GITHUB_REPOSITORY: "vimma-browser/vimma",
            RELEASE_ENABLED: release,
            MACOS_RELEASE_ENABLED: macos,
            GITHUB_STEP_SUMMARY: join(dir, "summary"),
            RUNNER_TEMP: dir,
            GH_TOKEN: "ghs_stub",
          },
        },
      );
      return { ...result, log: readFileSync(log, "utf8").replaceAll(dir, "<RUNNER_TEMP>") };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("the start step dispatches main's copy once the cask is on the published release", () => {
    const result = startWith({});
    expect(result.status).toBe(0);
    expect(result.log).toBe(
      "curl -sS --proto =https --retry 3 -o <RUNNER_TEMP>/release.json -w %{http_code} -H Authorization: Bearer ghs_stub https://api.github.com/repos/vimma-browser/vimma/releases/tags/v0.1.11\n" +
        "gh workflow run homebrew.yml --repo vimma-browser/vimma --ref main -f tag=v0.1.11\n",
    );
  });

  // The macOS files usually reach the release after it is published; macos-tap starts the push.
  it("the start step leaves a release without the cask to release.yml's macos-tap", () => {
    const result = startWith({ cask: false });
    expect(result.status).toBe(0);
    expect(result.log).not.toContain("gh ");
    expect(result.stdout).toContain("::notice::");
    expect(result.stdout).toContain("macos-tap");
  });

  it.each([
    ["RELEASE_ENABLED is not true", { release: "" }],
    ["MACOS_RELEASE_ENABLED is not true", { macos: "false" }],
  ])("the start step does nothing, green, when %s", (_, options) => {
    const result = startWith(options);
    expect(result.status).toBe(0);
    expect(result.log).toBe("");
    expect(result.stdout).toContain("::notice::");
  });

  it.each(["v0.1", "v0.1.11-rc1", "0.1.11", "v0.1.11\n", "v0.1.11; true"])(
    "the start step refuses the tag %j before anything is fetched",
    (tag) => {
      const result = startWith({ tag });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toContain("::error::");
      expect(result.log).toBe("");
    },
  );

  // GitHub keeps one pending run per concurrency group: the release event's run, which only
  // starts another, has a group of its own, so it never waits behind or replaces a tap push.
  it("runs one tap push per tag at a time, the release event's run apart", () => {
    expect(file).toMatch(
      /^concurrency:\n {2}group: homebrew-\$\{\{ github\.event_name \}\}-\$\{\{ github\.event\.release\.tag_name \|\| inputs\.tag \}\}\n {2}cancel-in-progress: false$/m,
    );
  });

  // releases/download/<tag>/ serves a published release's assets only: a draft's are a 404, so
  // the job cannot push a draft's cask even when started by hand for its tag.
  it("takes the cask from the published release only, with no GitHub token", () => {
    const brew = job("homebrew");
    expect(brew).toMatch(/^ {4}permissions: \{\}$/m);
    expect(brew).not.toMatch(/github\.token|GH_TOKEN|gh release|gh api|actions\/checkout|node /);
    const fetch = runOf(brew, FETCH);
    expect(fetch).toContain('base="https://github.com/$GITHUB_REPOSITORY/releases/download/$TAG"');
    expect(fetch).toMatch(/curl -fsSL/);
    expect(fetch).toContain("for f in SHA256SUMS-macos SHA256SUMS-macos.sigstore.json; do");
    expect(fetch).toMatch(/grep -E ' {2}vimma\\\.rb\$' SHA256SUMS-macos/);
    expect(fetch).toContain("sha256sum -c -");
    // a signed SHA256SUMS-macos is not bound to its tag: the cask must be this release's version
    expect(fetch).toContain(`grep -qx "  version \\"\${TAG#v}\\"" vimma.rb`);
  });

  /**
   * Runs the download step against a stub `curl` that serves `files` (name -> content) and 404s
   * the rest.
   */
  const fetchWith = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "homebrew-fetch-"));
    try {
      const served = join(dir, "served");
      execFileSync("mkdir", ["-p", served, join(dir, "bin"), join(dir, "work")]);
      for (const [name, content] of Object.entries(files)) {
        writeFileSync(join(served, name), content);
      }
      // curl -fsSL -o <file> <url>: copies the served file named by the URL's last segment
      writeFileSync(
        join(dir, "bin", "curl"),
        `#!/bin/sh\nout=$3; name=\${4##*/}\n[ -f "${served}/$name" ] || exit 22\ncp "${served}/$name" "$out"\n`,
        { mode: 0o755 },
      );
      const output = join(dir, "output");
      writeFileSync(output, "");
      const result = spawnSync("bash", ["-e", "-c", runOf(job("homebrew"), FETCH)], {
        cwd: join(dir, "work"),
        encoding: "utf8",
        env: {
          PATH: `${join(dir, "bin")}:${process.env.PATH}`,
          HOME: dir,
          TAG: "v0.1.6",
          GITHUB_REPOSITORY: "vimma-browser/vimma",
          GITHUB_OUTPUT: output,
        },
      });
      return { ...result, outputs: readFileSync(output, "utf8") };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const rb = 'cask "vimma" do\n  version "0.1.6"\nend\n';
  const sums = `${createHash("sha256").update(rb).digest("hex")}  vimma.rb\n`;

  it("the download step accepts the release's cask listed in SHA256SUMS-macos", () => {
    const result = fetchWith({ "vimma.rb": rb, "SHA256SUMS-macos": sums });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.outputs).toBe("ready=true\n");
  });

  // release.yml's macos-tap dispatches this only once the cask is on the published release.
  it("a release without the cask is an error", () => {
    const result = fetchWith({});
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("::error::");
    expect(result.outputs).toBe("");
  });

  it.each([
    [
      "a cask that does not match its checksum",
      { "vimma.rb": `${rb}#\n`, "SHA256SUMS-macos": sums },
    ],
    [
      "a cask of another version",
      {
        "vimma.rb": rb.replace("0.1.6", "0.1.5"),
        "SHA256SUMS-macos": `${createHash("sha256").update(rb.replace("0.1.6", "0.1.5")).digest("hex")}  vimma.rb\n`,
      },
    ],
    [
      "a SHA256SUMS-macos without the cask",
      { "vimma.rb": rb, "SHA256SUMS-macos": `${"0".repeat(64)}  vimma-0.1.6-macos-aarch64.dmg\n` },
    ],
    ["a missing SHA256SUMS-macos", { "vimma.rb": rb }],
  ])("the download step refuses %s", (_, files) => {
    const result = fetchWith(files);
    expect(result.status).not.toBe(0);
    expect(result.outputs).toBe("");
  });

  // An environment limited to main and v* tags holds the tap's deploy key, so a workflow on
  // another branch cannot read it.
  it("takes the tap key from the homebrew environment", () => {
    expect(job("homebrew")).toMatch(/^ {4}environment: homebrew$/m);
    expect(job("failure")).not.toContain("environment:");
  });

  it("checks SHA256SUMS-macos's signature against the documented identity when signing is on", () => {
    const brew = job("homebrew");
    expect(brew).toContain(`--certificate-identity-regexp '${IDENTITY_REGEXP}'`);
    expect(brew).toContain("--certificate-oidc-issuer https://token.actions.githubusercontent.com");
    expect(brew).toContain("cosign verify-blob --bundle SHA256SUMS-macos.sigstore.json");
    expect(brew).toMatch(
      /if: steps\.cask\.outputs\.ready == 'true' && vars\.SIGNING_ENABLED == 'true'/,
    );
  });

  it("checks the tag's form before anything is fetched", () => {
    const brew = job("homebrew");
    expect(brew).toContain("grep -Eqx 'v[0-9]+\\.[0-9]+\\.[0-9]+'");
    expect(brew.indexOf("Check the tag's form")).toBeLessThan(brew.indexOf("curl -fsSL"));
  });

  it("the tap key reaches only the push step", () => {
    expect(file.match(/secrets\.HOMEBREW_TAP_SSH_KEY/g)).toHaveLength(2);
    expect(job("homebrew")).toMatch(
      /^ {6}KEY_SET: \$\{\{ secrets\.HOMEBREW_TAP_SSH_KEY != '' \}\}$/m,
    );
    const push = job("homebrew").slice(job("homebrew").indexOf("- name: Push Casks/vimma.rb"));
    expect(push).toMatch(/^ {10}HOMEBREW_TAP_SSH_KEY: \$\{\{ secrets\.HOMEBREW_TAP_SSH_KEY \}\}$/m);
  });

  // github.com's Ed25519 host key, as GitHub publishes it (api.github.com/meta, ssh_keys; the
  // fingerprint SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU in GitHub's documentation).
  it("pushes Casks/vimma.rb to the tap over SSH with github.com's pinned host key", () => {
    const push = runOf(job("homebrew"), "Push Casks/vimma.rb");
    expect(job("homebrew")).toContain(
      "GITHUB_HOST_KEY: github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl",
    );
    expect(push).toContain("-o StrictHostKeyChecking=yes");
    expect(push).toContain("git clone git@github.com:vimma-browser/homebrew-tap.git tap");
    expect(push).toContain("cp vimma.rb tap/Casks/vimma.rb");
    expect(push).toContain("git add Casks/vimma.rb\n");
    expect(push).toContain('commit -m "vimma ${TAG#v}"');
    expect(push).toContain("git push origin HEAD:main");
    expect(push).not.toMatch(/--force|-f origin|\+HEAD/);
  });

  describe("the push step", () => {
    /**
     * Runs the push step against a bare repository standing in for the tap: `git clone` of the
     * tap's URL is redirected to it.
     * @param tapCask the tap's Casks/vimma.rb before the push, null for none
     */
    const push = (tapCask: string | null, tag: string) => {
      const dir = mkdtempSync(join(tmpdir(), "homebrew-push-"));
      try {
        const bare = join(dir, "tap.git");
        const git = (...args: string[]) =>
          execFileSync("git", args, { cwd: dir, stdio: "pipe", encoding: "utf8" });
        git("init", "-q", "--bare", "-b", "main", bare);
        git("clone", "-q", bare, "seed");
        const seed = join(dir, "seed");
        writeFileSync(join(seed, "README.md"), "tap\n");
        if (tapCask !== null) {
          execFileSync("mkdir", ["-p", join(seed, "Casks")]);
          writeFileSync(join(seed, "Casks/vimma.rb"), tapCask);
        }
        const id = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
        execFileSync("git", ["add", "-A"], { cwd: seed });
        execFileSync("git", [...id, "commit", "-qm", "seed"], { cwd: seed });
        execFileSync("git", ["push", "-q", "origin", "HEAD:main"], { cwd: seed });
        const work = join(dir, "work");
        execFileSync("mkdir", ["-p", work]);
        writeFileSync(
          join(work, "vimma.rb"),
          `cask "vimma" do\n  version "${tag.slice(1)}"\nend\n`,
        );
        const gitconfig = join(dir, "gitconfig");
        writeFileSync(
          gitconfig,
          `[url "${bare}"]\n\tinsteadOf = git@github.com:vimma-browser/homebrew-tap.git\n`,
        );
        const result = spawnSync(
          "bash",
          ["-e", "-c", runOf(job("homebrew"), "Push Casks/vimma.rb")],
          {
            cwd: work,
            encoding: "utf8",
            env: {
              PATH: process.env.PATH ?? "",
              HOME: dir,
              GIT_CONFIG_GLOBAL: gitconfig,
              TAG: tag,
              HOMEBREW_TAP_SSH_KEY: "not a key",
              GITHUB_HOST_KEY: "github.com ssh-ed25519 AAAA",
              MAINTAINER: "A Maintainer <a@example.org>",
            },
          },
        );
        const log = git("--git-dir", bare, "log", "--format=%s", "main");
        const now = git("--git-dir", bare, "show", "main:Casks/vimma.rb");
        return { ...result, log, now };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    it("commits the cask as vimma X.Y.Z", () => {
      const result = push(null, "v0.1.6");
      expect(result.stderr).not.toMatch(/error|fatal/i);
      expect(result.status).toBe(0);
      expect(result.log).toBe("vimma 0.1.6\nseed\n");
      expect(result.now).toContain('version "0.1.6"');
    });

    it("pushes nothing when the tap already has this cask", () => {
      const result = push('cask "vimma" do\n  version "0.1.6"\nend\n', "v0.1.6");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("::notice::");
      expect(result.log).toBe("seed\n");
    });

    // A re-run for an older release, after a newer one reached the tap, must not take users back.
    it("never replaces a newer cask with an older one", () => {
      const result = push('cask "vimma" do\n  version "0.1.10"\nend\n', "v0.1.9");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("::notice::");
      expect(result.log).toBe("seed\n");
      expect(result.now).toContain('version "0.1.10"');
    });
  });

  it("the failure issue tells how to re-run the tap push", () => {
    expect(job("failure")).toContain("gh workflow run homebrew.yml -f tag=$TAG");
    expect(job("failure")).toMatch(/^ {6}issues: write/m);
  });

  it("every action is pinned by a full commit SHA", () => {
    const uses = [...file.matchAll(/^\s+(?:- )?uses: (\S+)/gm)].map((m) => m[1] ?? "");
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u, u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });
});

// nix.yml: pushes the published release's Nix package to vimma-browser/nix as package.nix, as
// homebrew.yml pushes the cask, after its check job has built that package from the release
// tarball on the tag's ref (spec nix-package, decisions 9 and 13; docs/security/14, B27).
describe("nix.yml", () => {
  const file = readFileSync(new URL("../../../.github/workflows/nix.yml", import.meta.url), "utf8");
  const all = new Map<string, string>();
  {
    const body = file.slice(file.indexOf("\njobs:\n") + 7);
    const parts = body.split(/^ {2}([a-z][a-z0-9-]*):\n/m).slice(1);
    for (let i = 0; i < parts.length; i += 2) all.set(parts[i] ?? "", parts[i + 1] ?? "");
  }
  const job = (id: string) => all.get(id) ?? "";
  const CHECK_TAG = "Check the tag, and that this run is on it";
  const CHECK_RELEASE = "Read the release's metadata";
  const CHECK_FILES = "Download vimma.nix and the tarball, and check them against SHA256SUMS";
  const START = "Start the Nix push on main";
  const FORM = "Check the tag's and the SHA-256's form";
  const FETCH = "Download the published release's vimma.nix";
  const PUSH = "Push package.nix";
  const TAG_ON_TAG = "startsWith(github.ref, 'refs/tags/')";
  const ON_THE_TAG =
    `${TAG_ON_TAG} && ` +
    "(github.event_name == 'release' || github.event_name == 'workflow_dispatch') && " +
    "github.repository == 'vimma-browser/vimma'";
  const COMMIT = "c".repeat(40);
  const nixFile = (version: string, commit = COMMIT) =>
    `{ lib }:\nlet\n  version = "${version}";\n  commit = "${commit}";\nin\n{ }\n`;
  const sha = (data: string) => createHash("sha256").update(data).digest("hex");

  /**
   * Runs one step's script with stub `curl` (serving `served`, name -> content, by the URL's last
   * segment, and the release API from `api`) and a `gh` that logs its arguments.
   */
  const runStep = (
    script: string,
    {
      env = {},
      served = {},
      api = { code: 200, body: { draft: false, assets: [] as unknown[] } },
    }: {
      env?: Record<string, string>;
      served?: Record<string, string>;
      api?: { code: number; body: unknown };
    },
  ) => {
    const dir = mkdtempSync(join(tmpdir(), "nix-step-"));
    try {
      const bin = join(dir, "bin");
      const files = join(dir, "served");
      const work = join(dir, "work");
      mkdirSync(bin);
      mkdirSync(files);
      mkdirSync(work);
      for (const [name, content] of Object.entries(served))
        writeFileSync(join(files, name), content);
      writeFileSync(join(dir, "api.json"), JSON.stringify(api.body));
      const log = join(dir, "log");
      writeFileSync(log, "");
      // curl ... -o <file> [-w '%{http_code}'] <url>: the API answers `api`; a download URL
      // serves the file its last segment names, or fails as curl -f does on a 404.
      writeFileSync(
        join(bin, "curl"),
        `#!/bin/bash
echo "curl $*" >> "${log}"
out=/dev/stdout; w=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out=$2; shift ;; -w) w=$2; shift ;; -H) shift ;; https://*) url=$1 ;; esac
  shift
done
case "$url" in
  https://api.github.com/*) cat "${join(dir, "api.json")}" > "$out"; printf ${api.code} ;;
  *) name=\${url##*/}; [ -f "${files}/$name" ] || exit 22; cp "${files}/$name" "$out" ;;
esac
`,
        { mode: 0o755 },
      );
      writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "gh $*" >> "${log}"\n`, { mode: 0o755 });
      const output = join(dir, "output");
      writeFileSync(output, "");
      const result = spawnSync("bash", ["-e", "-c", script], {
        cwd: work,
        encoding: "utf8",
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          HOME: dir,
          TAG: "v0.1.40",
          GITHUB_REPOSITORY: "vimma-browser/vimma",
          GITHUB_REF: "refs/tags/v0.1.40",
          GITHUB_SHA: COMMIT,
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: join(dir, "summary"),
          RUNNER_TEMP: dir,
          GH_TOKEN: "ghs_stub",
          RELEASE_ENABLED: "true",
          NIX_RELEASE_ENABLED: "true",
          ...env,
        },
      });
      return {
        ...result,
        log: readFileSync(log, "utf8").replaceAll(dir, "<RUNNER_TEMP>"),
        outputs: readFileSync(output, "utf8"),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const published = (names: string[]) => ({
    code: 200,
    body: { draft: false, assets: names.map((name) => ({ name, state: "uploaded" })) },
  });

  it("has the start job, the push job and its failure report", () => {
    expect([...all.keys()]).toEqual(["check", "start", "push", "failure"]);
    expect(job("failure")).toMatch(/^ {4}needs: \[check, start, push\]$/m);
  });

  // `released`, as homebrew.yml: never a pre-release, which Nix users must not be offered.
  it("runs when a release is published, or by dispatch with a tag; never on a push or a PR", () => {
    const on = triggersOf(file);
    expect(on).toMatch(
      /^on:\n {2}release:\n {4}types: \[released\]\n {2}workflow_dispatch:\n {4}inputs:\n {6}tag:\n/m,
    );
    expect(on).toMatch(/^ {6}sha256:\n(?: {8}.*\n)*? {8}required: false\n/m);
    expect(on).not.toMatch(/pull_request|push:|schedule:|workflow_run:|repository_dispatch/);
    expect(file).toMatch(
      /^env:\n {2}TAG: \$\{\{ github\.event\.release\.tag_name \|\| inputs\.tag \}\}$/m,
    );
    expect(file).toMatch(/^permissions: \{\}$/m);
  });

  it("reads the release event nowhere but the start condition, TAG and the concurrency group", () => {
    const outside = file
      .replace(/^ {2}TAG: .*$/m, "")
      .replace(/^ {2}group: .*$/m, "")
      .replaceAll(
        /^ {6}\(github\.event_name == 'release' \|\| github\.event_name == 'workflow_dispatch'\) &&$/gm,
        "",
      )
      .replace(/^ {6}github\.event_name == 'workflow_dispatch' &&$/m, "")
      .replace(/^ {6}\(github\.event_name == 'release' \|\| startsWith\(github\.ref, .*$/m, "");
    expect(outside).not.toMatch(/github\.event|GITHUB_EVENT|event_name/);
  });

  it("the push job runs only by dispatch, when the Nix release is enabled, here, from main", () => {
    expect(condition(job("push"))).toBe(
      "github.event_name == 'workflow_dispatch' && " +
        "vars.RELEASE_ENABLED == 'true' && github.repository == 'vimma-browser/vimma' && " +
        "github.ref == 'refs/heads/main' && vars.NIX_RELEASE_ENABLED == 'true'",
    );
    expect(job("push")).not.toMatch(/^ {4}needs:/m);
  });

  it("the failure report also covers check and start, on the release event and on the tag", () => {
    expect(condition(job("failure"))).toBe(
      "failure() && vars.RELEASE_ENABLED == 'true' && " +
        "github.repository == 'vimma-browser/vimma' && " +
        "(github.event_name == 'release' || startsWith(github.ref, 'refs/tags/') || " +
        "github.ref == 'refs/heads/main') && vars.NIX_RELEASE_ENABLED == 'true'",
    );
    expect(job("failure")).toMatch(/^ {4}permissions:\n {6}issues: write(?: #.*)?\n {4}[a-z]/m);
    expect(job("failure")).not.toMatch(/environment:|secrets\.|actions\/checkout|node |npm /);
  });

  it("the failure issue's re-run line runs nix.yml on the tag's ref, so that the check runs", () => {
    const run = runOf(job("failure"), "Open or update the failure issue");
    expect(run).toContain("gh workflow run nix.yml --ref $TAG -f tag=$TAG");
    // the tag's form is checked before it reaches the issue
    expect(run.indexOf("=~")).toBeGreaterThan(-1);
    expect(run.indexOf("=~")).toBeLessThan(run.indexOf("gh issue"));
  });

  // GitHub keeps one pending run per concurrency group: the runs on the tag's ref (check and
  // start) and the push from main have groups of their own, so neither waits behind the other.
  it("runs one push per tag at a time, the release event's run apart", () => {
    expect(file).toMatch(
      /^concurrency:\n {2}group: nix-\$\{\{ github\.ref \}\}-\$\{\{ github\.event\.release\.tag_name \|\| inputs\.tag \}\}\n {2}cancel-in-progress: false$/m,
    );
  });

  it("the runs on the tag's ref have a concurrency group apart from the push's", () => {
    // the tag's ref for the release event's run and a dispatch on the tag, refs/heads/main for
    // the push, and another branch's ref for a stray dispatch, which so never replaces the push
    expect(file).toContain("group: nix-${{ github.ref }}-");
  });

  it("passes the tag, the check's SHA-256 and every event value to run: through env only", () => {
    const parsed = load(file, { schema: CORE_SCHEMA }) as {
      jobs: Record<string, { steps?: { run?: unknown }[] }>;
    };
    const runs = Object.values(parsed.jobs).flatMap((j) =>
      (j.steps ?? []).map((s) => s.run).filter((r): r is string => typeof r === "string"),
    );
    expect(runs.length).toBeGreaterThan(5);
    for (const run of runs) expect(run, run.slice(0, 200)).not.toContain("${{");
    expect(job("start")).toMatch(/^ {6}CHECK_SHA256: \$\{\{ needs\.check\.outputs\.sha256 \}\}$/m);
    expect(job("push")).toMatch(/^ {6}CHECK_SHA256: \$\{\{ inputs\.sha256 \}\}$/m);
  });

  describe("the check job", () => {
    it("has a check job that runs only on the tag's ref, before start", () => {
      expect(condition(job("check"))).toBe(ON_THE_TAG);
      expect(job("start")).toMatch(/^ {4}needs: check$/m);
    });

    it("the check job holds contents: read only, with no environment and no secret", () => {
      expect(job("check")).toMatch(/^ {4}permissions:\n {6}contents: read(?: #.*)?\n {4}[a-z]/m);
      expect(job("check")).not.toMatch(/environment:|secrets\.|id-token/);
      expect(job("check")).not.toMatch(/actions\/cache|^\s+cache:/m);
      expect(job("check")).toContain("persist-credentials: false");
    });

    it.each([
      ["RELEASE_ENABLED is not true", { env: { RELEASE_ENABLED: "" } }],
      ["NIX_RELEASE_ENABLED is not true", { env: { NIX_RELEASE_ENABLED: "false" } }],
    ])("the check job builds nothing, green, when %s", (_, options) => {
      const result = runStep(runOf(job("check"), CHECK_TAG), options);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("::notice::");
      expect(result.outputs).toBe("");
    });

    it("the check job builds nothing, green, when the release has no vimma.nix", () => {
      const result = runStep(runOf(job("check"), CHECK_RELEASE), {
        api: published(["SHA256SUMS", "vimma-0.1.40-linux-x86_64.tar.xz"]),
      });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("::notice::");
      expect(result.outputs).toBe("");
      // every later step needs listed=true
      for (const step of [CHECK_FILES, "Nix (pinned by version and SHA-256)"]) {
        const at = job("check").indexOf(`- name: ${step}\n`);
        expect(job("check").slice(at, at + 200), step).toContain(
          "if: steps.release.outputs.listed == 'true'",
        );
      }
    });

    it("the check job builds nothing, green, for a pre-release", () => {
      const pre = published(["SHA256SUMS", "vimma.nix"]);
      const result = runStep(runOf(job("check"), CHECK_RELEASE), {
        api: { code: 200, body: { ...pre.body, prerelease: true } },
      });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("::notice::");
      expect(result.outputs).toBe("");
    });

    it("the check job reads the release's metadata and lists vimma.nix once it is published", () => {
      const result = runStep(runOf(job("check"), CHECK_RELEASE), {
        api: published(["SHA256SUMS", "vimma.nix"]),
      });
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.outputs).toBe("listed=true\n");
      expect(result.log).toBe(
        "curl -sS --proto =https --retry 3 -o <RUNNER_TEMP>/release.json -w %{http_code} -H Authorization: Bearer ghs_stub https://api.github.com/repos/vimma-browser/vimma/releases/tags/v0.1.40\n",
      );
    });

    it.each(["refs/heads/main", "refs/tags/v0.1.39", "refs/tags/v0.1.40x"])(
      "the check job refuses a dispatch whose tag input is not its ref (%s)",
      (ref) => {
        const result = runStep(runOf(job("check"), CHECK_TAG), { env: { GITHUB_REF: ref } });
        expect(result.status).not.toBe(0);
        expect(result.stdout).toContain("::error::");
        expect(result.outputs).toBe("");
      },
    );

    it.each(["v0.1", "v0.1.40-rc1", "0.1.40", "v0.1.40\n", "v0.1.40; true"])(
      "the check job refuses the tag %j before anything is fetched",
      (tag) => {
        const result = runStep(runOf(job("check"), CHECK_TAG), {
          env: { TAG: tag, GITHUB_REF: `refs/tags/${tag}` },
        });
        expect(result.status).not.toBe(0);
        expect(result.log).toBe("");
      },
    );

    const tarball = "vimma-0.1.40-linux-x86_64.tar.xz";
    const goodNix = nixFile("0.1.40");
    const goodFiles = {
      "vimma.nix": goodNix,
      [tarball]: "tarball\n",
      SHA256SUMS: `${sha("tarball\n")}  ${tarball}\n${sha(goodNix)}  vimma.nix\n`,
    };
    const files = (served: Record<string, string>) =>
      runStep(runOf(job("check"), CHECK_FILES), { served });

    it("the check job gives the SHA-256 of the vimma.nix it checked as an output", () => {
      const result = files(goodFiles);
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.outputs).toBe(`sha256=${sha(goodNix)}\n`);
      expect(job("check")).toMatch(
        /^ {4}outputs:\n {6}sha256: \$\{\{ steps\.files\.outputs\.sha256 \}\}$/m,
      );
    });

    it.each([
      ["a vimma.nix that does not match SHA256SUMS", { "vimma.nix": `${goodNix}#\n` }],
      ["a tarball that does not match SHA256SUMS", { [tarball]: "other\n" }],
      ["a SHA256SUMS without vimma.nix", { SHA256SUMS: `${sha("tarball\n")}  ${tarball}\n` }],
      ["a missing tarball", { [tarball]: undefined }],
      [
        "a vimma.nix of another version",
        {
          "vimma.nix": nixFile("0.1.39"),
          SHA256SUMS: `${sha("tarball\n")}  ${tarball}\n${sha(nixFile("0.1.39"))}  vimma.nix\n`,
        },
      ],
      [
        "a vimma.nix built from another commit than the tag's",
        {
          "vimma.nix": nixFile("0.1.40", "d".repeat(40)),
          SHA256SUMS: `${sha("tarball\n")}  ${tarball}\n${sha(nixFile("0.1.40", "d".repeat(40)))}  vimma.nix\n`,
        },
      ],
    ])("the check job refuses %s", (_, change) => {
      const served = Object.fromEntries(
        Object.entries({ ...goodFiles, ...change }).filter(([, v]) => v !== undefined),
      ) as Record<string, string>;
      const result = files(served);
      expect(result.status).not.toBe(0);
      expect(result.outputs).toBe("");
    });

    it("the check job checks vimma.nix and the tarball against SHA256SUMS before it installs Nix", () => {
      const check = job("check");
      const at = (s: string) => check.indexOf(s);
      expect(at(`- name: ${CHECK_FILES}`)).toBeGreaterThan(-1);
      expect(at(`- name: ${CHECK_FILES}`)).toBeLessThan(at("tools/package/install-nix.sh"));
      const run = runOf(check, CHECK_FILES);
      expect(run).toContain('base="https://github.com/$GITHUB_REPOSITORY/releases/download/$TAG"');
      expect(run).toContain("sha256sum -c -");
    });

    it("the check job builds vimma.nix against the pinned nixpkgs and runs nix-smoke.sh", () => {
      const check = job("check");
      expect(check).toMatch(/^ {8}run: tools\/package\/install-nix\.sh$/m);
      expect(check).toMatch(
        /- name: Build vimma\.nix from the release tarball and smoke-test it\n {8}if: steps\.release\.outputs\.listed == 'true'\n {8}run: \|\n {10}tools\/package\/nix-smoke\.sh "\$RUNNER_TEMP\/nix\/vimma\.nix" "\$RUNNER_TEMP\/nix\/vimma-\$\{TAG#v\}-linux-x86_64\.tar\.xz"\n/,
      );
      // nix-smoke.sh builds against tools/package/nixpkgs.json unless told otherwise
      expect(check).not.toContain("--nixpkgs");
      expect(check).toMatch(/^ {4}runs-on: ubuntu-24\.04$/m);
      expect(check).toMatch(/^ {4}timeout-minutes: 20$/m);
      // the token reaches neither Nix nor the smoke script
      const smoke = check.slice(check.indexOf("- name: Nix (pinned"));
      expect(smoke).not.toMatch(/GH_TOKEN|github\.token|NIX_CONFIG|access-tokens/);
      expect(check).not.toMatch(/^ {6}GH_TOKEN:/m);
    });
  });

  describe("the start job", () => {
    const startWith = (
      options: { env?: Record<string, string>; api?: { code: number; body: unknown } } = {},
    ) =>
      runStep(runOf(job("start"), START), {
        api: published(["SHA256SUMS", "vimma.nix"]),
        ...options,
        env: { CHECK_SHA256: "a".repeat(64), ...options.env },
      });

    it("start runs only on the tag's ref: the published release's run, or a dispatch on the tag", () => {
      expect(condition(job("start"))).toBe(ON_THE_TAG);
    });

    it("start needs the check job, so the push starts only once the check has passed", () => {
      expect(job("start")).toMatch(/^ {4}needs: check$/m);
      // GitHub's implicit success(): no status function in its condition
      expect(condition(job("start"))).not.toMatch(/always\(\)|failure\(\)|cancelled\(\)/);
    });

    it("start holds actions: write and contents: read, no environment and no secret", () => {
      expect(job("start")).toMatch(
        /^ {4}permissions:\n {6}actions: write(?: #.*)?\n {6}contents: read(?: #.*)?\n {4}[a-z]/m,
      );
      expect(job("start")).not.toMatch(
        /environment:|secrets\.|actions\/checkout|setup-node|node |npm /,
      );
    });

    it("start passes the check's SHA-256 of vimma.nix to main's copy once its form is checked", () => {
      const result = startWith();
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.log).toBe(
        "curl -sS --proto =https --retry 3 -o <RUNNER_TEMP>/release.json -w %{http_code} -H Authorization: Bearer ghs_stub https://api.github.com/repos/vimma-browser/vimma/releases/tags/v0.1.40\n" +
          `gh workflow run nix.yml --repo vimma-browser/vimma --ref main -f tag=v0.1.40 -f sha256=${"a".repeat(64)}\n`,
      );
    });

    it("start starts nothing, green, for a pre-release", () => {
      const pre = published(["SHA256SUMS", "vimma.nix"]);
      const result = startWith({ api: { code: 200, body: { ...pre.body, prerelease: true } } });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("::notice::");
      expect(result.log).not.toContain("gh ");
    });

    it("start fails when the release lists vimma.nix but the check gave no SHA-256", () => {
      const result = startWith({ env: { CHECK_SHA256: "" } });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toContain("::error::");
      expect(result.log).not.toContain("gh ");
    });

    it.each(["A".repeat(64), "a".repeat(63), `${"a".repeat(64)}\n`, "x; true"])(
      "start refuses the check's SHA-256 %j before anything is fetched",
      (sha256) => {
        const result = startWith({ env: { CHECK_SHA256: sha256 } });
        expect(result.status).not.toBe(0);
        expect(result.log).toBe("");
      },
    );

    it("start takes its tag from the release event or the tag input, never from the check job", () => {
      expect(job("start")).not.toMatch(/needs\.check\.outputs\.(?!sha256)/);
      expect(job("start")).not.toMatch(/^ {6}TAG:/m);
    });

    it.each([
      ["RELEASE_ENABLED is not true", { RELEASE_ENABLED: "" }],
      ["NIX_RELEASE_ENABLED is not true", { NIX_RELEASE_ENABLED: "false" }],
    ])("the start step does nothing, green, when %s", (_, env) => {
      const result = startWith({ env });
      expect(result.status).toBe(0);
      expect(result.log).toBe("");
      expect(result.stdout).toContain("::notice::");
    });

    it.each(["v0.1", "v0.1.40-rc1", "0.1.40", "v0.1.40\n", "v0.1.40; true"])(
      "the start step refuses the tag %j before anything is fetched",
      (tag) => {
        const result = startWith({ env: { TAG: tag } });
        expect(result.status).not.toBe(0);
        expect(result.stdout).toContain("::error::");
        expect(result.log).toBe("");
      },
    );
  });

  describe("the push job", () => {
    const nix = nixFile("0.1.40");
    const sums = `${sha("tarball\n")}  vimma-0.1.40-linux-x86_64.tar.xz\n${sha(nix)}  vimma.nix\n`;
    const fetchWith = (served: Record<string, string>, env: Record<string, string> = {}) =>
      runStep(runOf(job("push"), FETCH), { served, env });

    it("takes the key from the nix environment", () => {
      expect(job("push")).toMatch(/^ {4}environment: nix$/m);
      for (const id of ["check", "start", "failure"])
        expect(job(id), id).not.toContain("environment:");
    });

    it("the key reaches only the push step", () => {
      expect(file.match(/secrets\.NIX_SSH_KEY/g)).toHaveLength(2);
      expect(job("push")).toMatch(/^ {6}KEY_SET: \$\{\{ secrets\.NIX_SSH_KEY != '' \}\}$/m);
      const push = job("push").slice(job("push").indexOf(`- name: ${PUSH}`));
      expect(push).toMatch(/^ {10}NIX_SSH_KEY: \$\{\{ secrets\.NIX_SSH_KEY \}\}$/m);
      expect(file.match(/secrets\./g)).toHaveLength(2);
    });

    it("takes vimma.nix from the published release only, with no GitHub token", () => {
      const push = job("push");
      expect(push).toMatch(/^ {4}permissions: \{\}$/m);
      expect(push).not.toMatch(/github\.token|GH_TOKEN|gh release|gh api|actions\/checkout|node /);
      const fetch = runOf(push, FETCH);
      expect(fetch).toContain(
        'base="https://github.com/$GITHUB_REPOSITORY/releases/download/$TAG"',
      );
      expect(fetch).toContain("for f in SHA256SUMS SHA256SUMS.sigstore.json; do");
      expect(fetch).toContain("sha256sum -c -");
    });

    it("runs no repository code and no Nix, and restores no Actions cache", () => {
      const push = job("push")
        .split("\n")
        .filter((l) => !/^\s*#/.test(l))
        .join("\n");
      expect(push).not.toMatch(
        /actions\/checkout|tools\/|install-nix|nix-smoke|nix-build|nix-store|actions\/cache|^\s+cache:/m,
      );
    });

    it("checks the tag's form before anything is fetched", () => {
      const push = job("push");
      expect(push.indexOf(`- name: ${FORM}`)).toBeGreaterThan(-1);
      expect(push.indexOf(`- name: ${FORM}`)).toBeLessThan(push.indexOf("curl "));
    });

    it.each([
      ["v0.1", ""],
      ["v0.1.40; true", ""],
      ["v0.1.40", "A".repeat(64)],
      ["v0.1.40", "a".repeat(63)],
      ["v0.1.40", "a; true"],
    ])(
      "the push checks the form of the tag %j and the check's SHA-256 %j before anything is fetched",
      (tag, sha256) => {
        const result = runStep(runOf(job("push"), FORM), {
          env: { TAG: tag, CHECK_SHA256: sha256 },
        });
        expect(result.status).not.toBe(0);
        expect(result.stdout).toContain("::error::");
      },
    );

    it("the form step accepts a release tag with or without the check's SHA-256", () => {
      for (const sha256 of ["", "a".repeat(64)]) {
        const result = runStep(runOf(job("push"), FORM), { env: { CHECK_SHA256: sha256 } });
        expect(result.status, sha256).toBe(0);
      }
    });

    it("the download step accepts the release's vimma.nix listed in SHA256SUMS", () => {
      const result = fetchWith({ "vimma.nix": nix, SHA256SUMS: sums });
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.outputs).toBe("ready=true\n");
    });

    it("the push takes a vimma.nix whose SHA-256 is the one the check gave", () => {
      const result = fetchWith({ "vimma.nix": nix, SHA256SUMS: sums }, { CHECK_SHA256: sha(nix) });
      expect(result.status).toBe(0);
      expect(result.outputs).toBe("ready=true\n");
    });

    it("the push refuses a vimma.nix whose SHA-256 is not the one the check gave", () => {
      const result = fetchWith(
        { "vimma.nix": nix, SHA256SUMS: sums },
        { CHECK_SHA256: "b".repeat(64) },
      );
      expect(result.status).not.toBe(0);
      expect(result.stdout).toContain("::error::");
      expect(result.outputs).toBe("");
    });

    // A dispatch of main's copy by hand, without the check, is the documented way to push an
    // earlier tag whose own check cannot run; it says so in a notice.
    it("without the check's SHA-256, the push takes the release's vimma.nix unchecked", () => {
      const result = fetchWith({ "vimma.nix": nix, SHA256SUMS: sums }, { CHECK_SHA256: "" });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("::warning::");
      expect(result.outputs).toBe("ready=true\n");
    });

    // start dispatches the push only once it has seen the file on the release, so a missing one
    // here is a fault, unlike in start.
    it("the download step fails on a release without vimma.nix", () => {
      const result = fetchWith({ SHA256SUMS: sums });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toContain("::error::");
      expect(result.outputs).toBe("");
    });

    it.each([
      [
        "a vimma.nix that does not match SHA256SUMS",
        { "vimma.nix": `${nix}#\n`, SHA256SUMS: sums },
      ],
      [
        "a SHA256SUMS without vimma.nix",
        { "vimma.nix": nix, SHA256SUMS: `${sha("tarball\n")}  vimma-0.1.40-linux-x86_64.tar.xz\n` },
      ],
      ["a missing SHA256SUMS", { "vimma.nix": nix }],
      [
        "a vimma.nix of another version",
        { "vimma.nix": nixFile("0.1.39"), SHA256SUMS: `${sha(nixFile("0.1.39"))}  vimma.nix\n` },
      ],
      [
        "a vimma.nix with two version lines",
        {
          "vimma.nix": `${nix}  version = "0.1.41";\n`,
          SHA256SUMS: `${sha(`${nix}  version = "0.1.41";\n`)}  vimma.nix\n`,
        },
      ],
    ])("the download step refuses %s", (_, served) => {
      const result = fetchWith(served);
      expect(result.status).not.toBe(0);
      expect(result.outputs).toBe("");
    });

    it("checks SHA256SUMS's signature against the documented identity when signing is on", () => {
      const push = job("push");
      expect(push).toContain(`--certificate-identity-regexp '${IDENTITY_REGEXP}'`);
      expect(push).toContain(
        "--certificate-oidc-issuer https://token.actions.githubusercontent.com",
      );
      expect(push).toContain("cosign verify-blob --bundle SHA256SUMS.sigstore.json");
      expect(push).toMatch(
        /if: steps\.package\.outputs\.ready == 'true' && vars\.SIGNING_ENABLED == 'true'/,
      );
    });

    // github.com's Ed25519 host key, as GitHub publishes it (api.github.com/meta, ssh_keys).
    it("pushes package.nix over SSH with github.com's pinned host key, never with --force", () => {
      const push = runOf(job("push"), PUSH);
      expect(job("push")).toContain(
        "GITHUB_HOST_KEY: github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl",
      );
      expect(push).toContain("-o StrictHostKeyChecking=yes");
      expect(push).toContain(
        "git clone --quiet --branch main git@github.com:vimma-browser/nix.git nix",
      );
      expect(push).toContain("cp ../vimma.nix package.nix");
      // the commit changes package.nix alone
      expect(push).toContain("git add package.nix\n");
      expect(push).not.toMatch(/git add (?!package\.nix\n)|git commit[^\n]* -a|commit --all/);
      expect(push).toContain('[ "$(git diff --cached --name-only)" = package.nix ]');
      expect(push).toContain("git push --quiet origin HEAD:main");
      expect(push).not.toMatch(/--force|-f origin|\+HEAD|push -f/);
    });

    describe("the push step", () => {
      /**
       * Runs the push step against a bare repository standing in for vimma-browser/nix: `git
       * clone` of its URL is redirected there. `moves` is how many of the step's pushes find main
       * moved: a stand-in `git` pushes a flake.lock commit to the bare repository first.
       * @param current the repository's package.nix before the push, null for none
       */
      const push = (
        current: string | null,
        tag: string,
        moves = 0,
        moved: string | null = null,
      ) => {
        const dir = mkdtempSync(join(tmpdir(), "nix-push-"));
        try {
          const bare = join(dir, "nix.git");
          const git = (...args: string[]) =>
            execFileSync("git", args, { cwd: dir, stdio: "pipe", encoding: "utf8" });
          git("init", "-q", "--bare", "-b", "main", bare);
          git("clone", "-q", bare, "seed");
          const seed = join(dir, "seed");
          writeFileSync(join(seed, "flake.lock"), "0\n");
          if (current !== null) writeFileSync(join(seed, "package.nix"), current);
          const id = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
          execFileSync("git", ["add", "-A"], { cwd: seed });
          execFileSync("git", [...id, "commit", "-qm", "seed"], { cwd: seed });
          execFileSync("git", ["push", "-q", "origin", "HEAD:main"], { cwd: seed });
          const work = join(dir, "work");
          const bin = join(dir, "bin");
          mkdirSync(work);
          mkdirSync(bin);
          writeFileSync(join(work, "vimma.nix"), nixFile(tag.slice(1)));
          writeFileSync(join(dir, "moves"), String(moves));
          if (moved !== null) writeFileSync(join(dir, "moved.nix"), moved);
          const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
          // Before each of the first `moves` pushes, the lock refresh moves main.
          writeFileSync(
            join(bin, "git"),
            `#!/bin/bash
if [ "$1" = push ] && [ "$(cat "${dir}/moves")" -gt 0 ]; then
  echo $(( $(cat "${dir}/moves") - 1 )) > "${dir}/moves"
  ( cd "${seed}" && "${realGit}" pull -q --rebase origin main && date +%s%N > flake.lock &&
    { [ ! -f "${dir}/moved.nix" ] || cp "${dir}/moved.nix" package.nix; } && "${realGit}" add -A &&
    "${realGit}" -c user.name=t -c user.email=t@example.invalid commit -qam lock &&
    "${realGit}" push -q origin HEAD:main ) >&2
fi
exec "${realGit}" "$@"
`,
            { mode: 0o755 },
          );
          const gitconfig = join(dir, "gitconfig");
          writeFileSync(
            gitconfig,
            `[url "${bare}"]\n\tinsteadOf = git@github.com:vimma-browser/nix.git\n`,
          );
          const result = spawnSync("bash", ["-e", "-c", runOf(job("push"), PUSH)], {
            cwd: work,
            encoding: "utf8",
            env: {
              PATH: `${bin}:${process.env.PATH ?? ""}`,
              HOME: dir,
              GIT_CONFIG_GLOBAL: gitconfig,
              TAG: tag,
              NIX_SSH_KEY: "not a key",
              GITHUB_HOST_KEY: "github.com ssh-ed25519 AAAA",
              MAINTAINER: "A Maintainer <a@example.org>",
            },
          });
          const log = git("--git-dir", bare, "log", "--format=%s %an", "main");
          const changed = git("--git-dir", bare, "show", "--format=", "--name-only", "main");
          const now = spawnSync("git", ["--git-dir", bare, "show", "main:package.nix"], {
            encoding: "utf8",
          }).stdout;
          return { ...result, log, changed, now };
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      };

      it("commits the package as vimma X.Y.Z", () => {
        const result = push(null, "v0.1.40");
        expect(result.stderr).not.toMatch(/error|fatal/i);
        expect(result.status).toBe(0);
        expect(result.log).toBe("vimma 0.1.40 A Maintainer\nseed t\n");
        expect(result.changed).toBe("package.nix\n");
        expect(result.now).toBe(nixFile("0.1.40"));
      });

      it("replaces an older package", () => {
        const result = push(nixFile("0.1.39"), "v0.1.40");
        expect(result.status).toBe(0);
        expect(result.log).toBe("vimma 0.1.40 A Maintainer\nseed t\n");
        expect(result.now).toBe(nixFile("0.1.40"));
      });

      it("pushes nothing when the Nix repository already has this package", () => {
        const result = push(nixFile("0.1.40"), "v0.1.40");
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("::notice::");
        expect(result.log).toBe("seed t\n");
      });

      it("never replaces a newer package with an older one", () => {
        const result = push(nixFile("0.1.41"), "v0.1.40");
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("::notice::");
        expect(result.log).toBe("seed t\n");
        expect(result.now).toBe(nixFile("0.1.41"));
      });

      // Two releases' pushes run in groups of their own: a newer one that lands between this
      // push's clone and its push must not be replaced by the retry.
      it("on a main that moved to a newer package, the retry pushes nothing", () => {
        const result = push(nixFile("0.1.39"), "v0.1.40", 1, nixFile("0.1.41"));
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("::notice::");
        expect(result.log).toBe("lock t\nseed t\n");
        expect(result.now).toBe(nixFile("0.1.41"));
      });

      it("rebases once onto a moved main, then fails", () => {
        const once = push(nixFile("0.1.39"), "v0.1.40", 1);
        expect(once.status).toBe(0);
        expect(once.log).toBe("vimma 0.1.40 A Maintainer\nlock t\nseed t\n");
        expect(once.changed).toBe("package.nix\n");
        const twice = push(nixFile("0.1.39"), "v0.1.40", 2);
        expect(twice.status).not.toBe(0);
        expect(twice.stdout).toContain("::error::");
        expect(twice.log).toBe("lock t\nlock t\nseed t\n");
        expect(twice.now).toBe(nixFile("0.1.39"));
      });
    });
  });

  it("no job restores or saves an Actions cache", () => {
    expect(file).not.toMatch(/actions\/cache|^\s+cache:|magic-nix-cache|cachix/m);
    // setup-node caches by itself unless told not to (tools/test/runner-node.test.ts)
    const setups = file.split("uses: actions/setup-node@").slice(1);
    for (const s of setups) expect(s.slice(0, 300)).toContain("package-manager-cache: false");
  });

  it("every action is pinned by a full commit SHA", () => {
    const uses = [...file.matchAll(/^\s+(?:- )?uses: (\S+)/gm)].map((m) => m[1] ?? "");
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u, u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });
});

// release-please's bumps and the release gate (spec release-versioning).
describe("release-please-config.json", () => {
  const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
  const config = json("../../../release-please-config.json");
  const manifest = json("../../../.release-please-manifest.json");
  const surfer = json("../../../surfer.json");

  // Every release bumps the patch, breaking changes too; the move to 0.2.0 or 1.0.0 is the
  // maintainer's, by a Release-As footer (runbook "Releases").
  it("bumps only the patch, whatever the commits say", () => {
    expect(config.versioning).toBe("always-bump-patch");
    expect(config.packages["."].versioning).toBeUndefined();
  });

  it("has no pre-1.0 bump rules that always-bump-patch would silently override", () => {
    expect(config["bump-minor-pre-major"]).toBeUndefined();
    expect(config["bump-patch-for-minor-pre-major"]).toBeUndefined();
  });

  it("pins no version for every release", () => {
    expect(config["release-as"]).toBeUndefined();
    expect(config.packages["."]["release-as"]).toBeUndefined();
  });

  // release.yml builds and uploads to the draft; publishing it is the maintainer's click, and
  // aur.yml's trigger. A release created published would be public before its assets exist.
  it("creates every release as a draft, with its tag", () => {
    expect(config.draft).toBe(true);
    expect(config["force-tag-creation"]).toBe(true);
    expect(config.prerelease).toBeUndefined();
  });

  // Issue #529: firefox-notes moves main's hand-written [Unreleased] lines into the release PR's
  // entry. release-please otherwise rebuilds its branch only when its own notes change, so a
  // merge that adds only a changelog line would leave the branch with the old lines, and the
  // PR would conflict with main on CHANGELOG.md.
  it("rebuilds the release PR from main on every run", () => {
    expect(config["always-update"]).toBe(true);
  });

  it("keeps the manifest at surfer.json's displayVersion", () => {
    expect(manifest["."]).toBe(surfer.brands.vimma.release.displayVersion);
  });
});

// `vimma --version` prints `Vimma <vimma> · Firefox <firefox>` (spec firefox-versions): every smoke
// check takes the expected line from tools/release/version-line.ts, never its own copy of it.
describe("--version smoke checks", () => {
  const workflow = (name: string) =>
    readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), "utf8");
  /**
   * The `run:` block of the step called `name`.
   */
  const step = (file: string, name: string) => {
    const start = file.indexOf(`- name: ${name}\n`);
    expect(start, name).toBeGreaterThan(-1);
    const rest = file.slice(start + 1);
    const end = rest.search(/\n {6}- (?:name|uses):/);
    return end === -1 ? rest : rest.slice(0, end);
  };

  it("nightly and release smoke checks compare --version with versionLine", () => {
    const nightly = workflow("nightly.yml");
    const release = workflow("release.yml");
    const checks = [
      step(nightly, "Smoke check"),
      step(release, "Smoke check"),
      step(release, "Smoke test the .deb and the AppImage"),
    ];
    for (const check of checks) {
      expect(check).toContain("node tools/release/version-line.ts");
      expect(check).toMatch(/--version/);
    }
    // the .deb and the AppImage are each compared with the line
    expect(checks[2]?.match(/= "\$line" \]/g)).toHaveLength(2);
    for (const file of [nightly, release]) expect(file).not.toContain("Vimma Vimma");
  });

  // docs/specs/m6a-updater.md §3: the install types the update check gives the built packages.
  it("the .deb and AppImage smoke test checks each install type, and the tarball's lack of one", () => {
    const smoke = step(workflow("release.yml"), "Smoke test the .deb and the AppImage");
    expect(smoke).toContain("type=$(node tools/package/install-type.ts /usr/lib/vimma)\n");
    expect(smoke).toContain('[ "$type" = deb ] || {');
    expect(smoke).toMatch(/--appimage-extract/);
    expect(smoke).toContain(
      'type=$(env -u APPIMAGE node tools/package/install-type.ts "$RUNNER_TEMP/squashfs-root/usr/lib/vimma")\n',
    );
    expect(smoke).toContain('[ "$type" = appimage ] || {');
    expect(smoke).toContain('listing=$(tar -tJf "./dist/vimma-$v-linux-x86_64.tar.xz")\n');
    expect(smoke).toContain('case "$listing" in *is-packaged-app*) echo');
  });

  it("the release smoke check also ties the line to the tag", () => {
    expect(step(workflow("release.yml"), "Smoke check")).toContain('"Vimma ${TAG#v} · Firefox "');
  });
});

// #563: `./mach package` wrote application.ini again after the build with a later build ID than
// the binary's, the manifest offered that ID, and the release offered itself to itself. Each
// build job fixes MOZ_BUILD_DATE before its first mach call, and a packaged build whose binary
// and application.ini disagree fails before anything is published.
describe("one build ID per build", () => {
  const workflow = (name: string) =>
    readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), "utf8");
  const FIX = "- name: Fix the build ID for every mach call\n";
  const SET = 'echo "MOZ_BUILD_DATE=$(date -u +%Y%m%d%H%M%S)" >> "$GITHUB_ENV"';
  const all = jobs();

  const fixedBeforeBuild = (block: string, label: string) => {
    const fix = block.indexOf(FIX);
    expect(fix, label).toBeGreaterThan(-1);
    expect(block.slice(fix, block.indexOf("\n      - ", fix + 1))).toContain(SET);
    expect(fix, label).toBeLessThan(block.indexOf("- name: Build\n"));
  };

  it("release.yml's Linux and macOS builds fix MOZ_BUILD_DATE before they build", () => {
    fixedBeforeBuild(all.get("build") ?? "", "build");
    fixedBeforeBuild(all.get("macos-build") ?? "", "macos-build");
  });

  it("nightly.yml fixes it too, so its packages carry the build ID they run with", () => {
    fixedBeforeBuild(workflow("nightly.yml"), "nightly.yml");
  });

  it("the Linux release checks the packaged tarball's binary against its application.ini", () => {
    const run = runOf(
      all.get("build") ?? "",
      "Package with mach (dist/vimma-<firefox>.en-US.linux-x86_64.tar.xz)",
    );
    expect(run).toContain(
      'node tools/release/build-id.ts --binary "$unpacked/vimma/vimma" --ini "$unpacked/vimma/application.ini"',
    );
  });

  it("the macOS smoke job checks the app from the dmg the same way", () => {
    const run = runOf(all.get("macos-smoke") ?? "", "Smoke check");
    expect(run).toContain(
      'node tools/release/build-id.ts --binary "$APP/Contents/MacOS/vimma" --ini "$APP/Contents/Resources/application.ini"',
    );
  });

  it("the nightly checks its package before uploading it", () => {
    const file = workflow("nightly.yml");
    const start = file.indexOf("- name: Package\n");
    const step = file.slice(start, file.indexOf("\n      - name:", start + 1));
    expect(step).toContain(
      'node tools/release/build-id.ts --binary "$unpacked/vimma/vimma" --ini "$unpacked/vimma/application.ini"',
    );
  });
});

// release-please.yml's post-steps (spec firefox-versions, decisions 7 and 8): the release PR's
// CHANGELOG.md heading and the GitHub Release's title name the Firefox version. They hold write
// tokens on every push to main, so their scopes and inputs are pinned here.
describe("release-please.yml", () => {
  const file = readFileSync(
    new URL("../../../.github/workflows/release-please.yml", import.meta.url),
    "utf8",
  );
  const all = new Map();
  {
    const body = file.slice(file.indexOf("\njobs:\n") + 7);
    const parts = body.split(/^ {2}([a-z][a-z0-9-]*):\n/m).slice(1);
    for (let i = 0; i < parts.length; i += 2) all.set(parts[i] ?? "", parts[i + 1] ?? "");
  }
  const job = (id: string) => (all.get(id) ?? "") as string;
  /** @param id job id -> its `permissions:` entries, comments dropped */
  const permissions = (id: string) => {
    const match = /^ {4}permissions:\n((?: {6}.*\n)+)/m.exec(job(id));
    return (match?.[1] ?? "")
      .split("\n")
      .map((l) => l.replace(/#.*$/, "").trim())
      .filter(Boolean);
  };

  it("has the release-please job, the two Firefox post-steps and the release build start", () => {
    expect([...all.keys()]).toEqual([
      "release-please",
      "firefox-notes",
      "release-title",
      "release-build",
      "security-release",
    ]);
    expect(job("security-release")).toMatch(/^ {4}needs: \[release-please, firefox-notes\]$/m);
    expect(job("release-build")).toMatch(/^ {4}needs: release-please$/m);
    expect(job("firefox-notes")).toMatch(/^ {4}needs: release-please$/m);
    expect(job("release-title")).toMatch(/^ {4}needs: release-please$/m);
  });

  it("release-please.yml grants nothing by default and each job only what it needs", () => {
    expect(file).toMatch(/^permissions: \{\}$/m);
    expect(permissions("release-please")).toEqual([
      "contents: write",
      "pull-requests: write",
      "issues: write",
    ]);
    expect(permissions("firefox-notes")).toEqual(["contents: read", "pull-requests: read"]);
    expect(permissions("release-title")).toEqual(["contents: write"]);
    expect(permissions("release-build")).toEqual(["actions: write"]);
    // reads and writes go through RELEASE_PLEASE_TOKEN; GITHUB_TOKEN only checks out main
    expect(permissions("security-release")).toEqual(["contents: read"]);
  });

  // Spec firefox-versions, decisions 11 to 15; docs/security/10-firefox-updates.md G9 and G10.
  it("security-release runs only on a push to main of vimma-browser/vimma", () => {
    const release = job("security-release");
    expect(condition(release)).toBe(
      "github.repository == 'vimma-browser/vimma' && github.event_name == 'push' && " +
        "github.ref == 'refs/heads/main' && vars.AUTO_SECURITY_RELEASE == 'true'",
    );
    // decide() checks the same again from the step's environment
    expect(release).toContain("AUTO_SECURITY_RELEASE: ${{ vars.AUTO_SECURITY_RELEASE }}");
    expect(release).toContain("run: node tools/release/security-release.ts");
    // main's code runs, never the release branch's
    expect(release).not.toMatch(/^ {10}ref:/m);
    expect(release).not.toMatch(/gh pr merge|--admin/);
  });

  // GITHUB_TOKEN's events start no workflow, except workflow_dispatch: the draft's build starts
  // without RELEASE_PLEASE_TOKEN, and runs release.yml from main, the identity users verify.
  it("release-build starts release.yml on main for the tag release-please just created", () => {
    const start = job("release-build");
    expect(condition(start)).toBe(
      "needs.release-please.outputs.release_created == 'true' && vars.RELEASE_ENABLED == 'true'",
    );
    expect(start).toContain("TAG: ${{ needs.release-please.outputs.tag_name }}");
    expect(start).toContain("GH_TOKEN: ${{ github.token }}");
    expect(start).toContain("grep -Eqx 'v[0-9]+\\.[0-9]+\\.[0-9]+'");
    expect(start).toContain(
      'gh api --method POST "repos/$GITHUB_REPOSITORY/actions/workflows/release.yml/dispatches" \\',
    );
    expect(start).toContain('-f ref=main -f "inputs[tag]=$TAG"');
    // it runs no repository code
    expect(start).not.toMatch(/actions\/checkout|setup-node|node /);
  });

  it("only release-title holds contents: write from GITHUB_TOKEN besides release-please", () => {
    for (const [id, block] of all) {
      expect(block.includes("contents: write"), id).toBe(
        id === "release-please" || id === "release-title",
      );
    }
  });

  it("no job runs on pull_request or pull_request_target", () => {
    const on = file.slice(file.indexOf("\non:\n"), file.indexOf("\npermissions:"));
    expect(on).not.toMatch(/pull_request/);
    expect(on).toMatch(/^ {2}push:\n {4}branches: \[main\]\n/m);
  });

  it("every action is pinned by a full commit SHA", () => {
    const uses = [...file.matchAll(/^\s+(?:- )?uses: (\S+)/gm)].map((m) => m[1] ?? "");
    expect(uses.length).toBeGreaterThan(3);
    for (const u of uses) expect(u, u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });

  it("no checkout keeps a token in .git/config", () => {
    for (const id of ["firefox-notes", "release-title", "security-release"]) {
      const checkouts = job(id).split("uses: actions/checkout@").slice(1);
      expect(checkouts, id).toHaveLength(1);
      expect(checkouts[0], id).toMatch(
        /^\S+ # v[\d.]+\n {8}with:\n(?: {10}.*\n)*? {10}persist-credentials: false\n/,
      );
    }
  });

  it("RELEASE_PLEASE_TOKEN reaches only release-please, the changelog push and the auto-merge", () => {
    const release = job("security-release");
    expect(release.match(/secrets\.RELEASE_PLEASE_TOKEN/g)).toHaveLength(1);
    expect(release).toMatch(/^ {10}RELEASE_TOKEN: \$\{\{ secrets\.RELEASE_PLEASE_TOKEN \}\}$/m);
    expect(job("release-title")).not.toContain("RELEASE_PLEASE_TOKEN");
    expect(job("release-build")).not.toContain("RELEASE_PLEASE_TOKEN");
    const notes = job("firefox-notes");
    expect(notes.match(/secrets\.RELEASE_PLEASE_TOKEN/g)).toHaveLength(1);
    // as an env var of the step, never in a `with:` or the checkout
    expect(notes).toMatch(/^ {10}PUSH_TOKEN: \$\{\{ secrets\.RELEASE_PLEASE_TOKEN \}\}$/m);
    expect(notes).toMatch(/GH_TOKEN="\$PUSH_TOKEN" gh api --method PUT /);
  });

  it("firefox-notes reads the release branch as data and does nothing without the token", () => {
    const notes = job("firefox-notes");
    // main's code runs; the release branch's files come through the contents API only
    expect(notes).not.toMatch(/^ {10}ref:/m);
    expect(notes).toContain("BRANCH: release-please--branches--main");
    expect(notes).toContain("node tools/release/firefox-notes.ts");
    expect(notes).toMatch(/if \[ -z "\$PUSH_TOKEN" \]; then\n\s+echo "::notice::/);
    expect(notes).toContain(
      "chore(release): unreleased lines and firefox $firefox in the changelog entry",
    );
    // the push names the blob it replaces, so a force-push by release-please in between fails it
    expect(notes).toContain("sha: $sha");
  });

  // Issue #529: the hand-written [Unreleased] lines become part of the release's entry, first in
  // the release PR's CHANGELOG.md, then in the GitHub release's notes from the tag's changelog.
  it("firefox-notes moves [Unreleased] into the new entry before naming the Firefox version", () => {
    const notes = job("firefox-notes");
    const move = notes.indexOf(
      'node tools/release/changelog.ts move "$dir/CHANGELOG.md" > "$dir/moved.md"',
    );
    const name = notes.indexOf(
      'node tools/release/firefox-notes.ts "$dir/moved.md" --surfer "$dir/surfer.json"',
    );
    expect(move).toBeGreaterThan(-1);
    expect(name).toBeGreaterThan(move);
  });

  it("release-title adds the tag's hand-written lines to the release notes", () => {
    const title = job("release-title");
    const add = title.indexOf(
      'node tools/release/changelog.ts notes "$dir/body.md" --changelog CHANGELOG.md --version "${TAG#v}" > "$dir/hand.md"',
    );
    const name = title.indexOf(
      'node tools/release/firefox-notes.ts "$dir/hand.md" --surfer surfer.json > "$dir/new.md"',
    );
    expect(add).toBeGreaterThan(-1);
    expect(name).toBeGreaterThan(add);
    // a changelog the step cannot read never leaves the release untitled
    expect(title).toMatch(
      /if ! node tools\/release\/changelog\.ts notes [^\n]*; then\n\s+echo "::warning::[^\n]*"\n\s+cp "\$dir\/body\.md" "\$dir\/hand\.md"\n\s+fi\n/,
    );
  });

  it("release-title runs only when a release was created and titles it with versionLine", () => {
    const title = job("release-title");
    expect(condition(title)).toBe("needs.release-please.outputs.release_created == 'true'");
    expect(title).toContain("ref: refs/tags/${{ needs.release-please.outputs.tag_name }}");
    expect(title).toContain("node tools/release/version-line.ts");
    expect(title).toContain("node tools/release/firefox-notes.ts");
    expect(title).toContain('"Vimma ${TAG#v} · Firefox "');
    expect(title).toMatch(
      /gh api --method PATCH "repos\/\$GITHUB_REPOSITORY\/releases\/\$RELEASE_ID"/,
    );
    // Edits the name and the body, and resends the tag it verified: a PATCH to a draft release
    // that leaves out tag_name detaches the draft from its tag (tag_name becomes untagged-...),
    // and publishing it then creates a new tag on the default branch. The draft flag stays as
    // release-please set it.
    expect(title).toMatch(
      /if \[ "\$\(jq -r \.tag_name "\$dir\/release\.json"\)" != "\$TAG" \]; then/,
    );
    expect(title).toContain(
      'jq -n --arg tag "$TAG" --arg name "$title" --rawfile body "$dir/new.md"',
    );
    expect(title).toContain("{tag_name: $tag, name: $name, body: $body}");
    // and no other tag_name anywhere in the job
    expect(title).not.toMatch(/tag_name: (?!\$tag\b)/);
    // and fails when GitHub's answer names another tag
    expect(title).toContain('[ "$(jq -r .tag_name "$dir/edited.json")" = "$TAG" ] || exit 1');
    expect(title).not.toMatch(
      /\bdraft\s*:\s*(?:true|false|\$)|make_latest|target_commitish|gh release (?:create|delete|upload|edit)/,
    );
    expect(job("release-please")).toMatch(
      /^ {6}release_created: \$\{\{ steps\.release\.outputs\.release_created \}\}$/m,
    );
  });
});

// Spec release-pgo-lto, delivery 2: release.yml's build job builds as release-pgo-trial.yml does
// while the repository variable RELEASE_PGO_ENABLED is `true` (decision 6), and exactly as before
// while it is not (behaviour 3). Everything after the compile keeps its files, names and signing
// jobs (behaviour 7). Parsed as YAML, like release-pgo-trial-workflow.test.ts.
describe("release.yml: the optimised build behind RELEASE_PGO_ENABLED", () => {
  type Step = {
    name?: string;
    uses?: string;
    run?: string;
    if?: string;
    with?: Record<string, unknown>;
  };
  type Job = { env?: Record<string, string>; steps: Step[]; "timeout-minutes"?: unknown };
  const doc = load(text, { schema: CORE_SCHEMA }) as { jobs: Record<string, Job> };
  const build = doc.jobs.build as Job;
  const steps = build.steps;
  const PGO_ONLY = "env.VIMMA_PGO == 'use'";
  const named = (name: string) => {
    const found = steps.find((s) => s.name === name);
    if (!found) throw new Error(`build: no step ${name}`);
    return found;
  };
  const at = (name: string) => steps.indexOf(named(name));
  const firstRun = (needle: string) => {
    const i = steps.findIndex((s) => String(s.run ?? "").includes(needle));
    expect(i, needle).toBeGreaterThan(-1);
    return i;
  };
  const ADDED = [
    "Mozilla's PGO profile for this Firefox revision",
    "Rust as Mozilla builds this Firefox",
    "Configure used the pinned Rust",
    "Jar log from a start of the package",
    "Package again with the jar log",
    "Check the optimised package",
    "Keep the profile record and the jar log",
  ];

  it("sets VIMMA_PGO for the build job only while RELEASE_PGO_ENABLED is true", () => {
    expect(build.env?.VIMMA_PGO).toBe("${{ vars.RELEASE_PGO_ENABLED == 'true' && 'use' || '' }}");
    expect(build.env?.VIMMA_UPDATES).toBe("1");
    for (const [id, job] of Object.entries(doc.jobs)) {
      if (id === "build") continue;
      expect(JSON.stringify(job), id).not.toMatch(/VIMMA_PGO|RELEASE_PGO_ENABLED|pgo-|jarlog/);
    }
  });

  it("every step this spec adds is conditional on RELEASE_PGO_ENABLED", () => {
    for (const name of ADDED) expect(named(name).if, name).toBe(PGO_ONLY);
    for (const s of steps) {
      const body = `${s.run ?? ""} ${JSON.stringify(s.with ?? {})}`;
      if (
        /pgo-profile\.ts|rust-toolchain\.ts|rustup|RUSTUP_TOOLCHAIN|jarlog|pgo-checks\.ts/.test(
          body,
        )
      ) {
        expect(s.if, s.name).toBe(PGO_ONLY);
      }
    }
  });

  it("with RELEASE_PGO_ENABLED off, a release runs the steps it ran before", () => {
    const off = steps.filter((s) => s.if !== PGO_ONLY);
    expect(off.map((s) => s.name ?? s.uses?.split("@")[0])).toEqual([
      "Check the tag's form",
      "The tag is on main",
      "actions/checkout",
      "actions/setup-node",
      "npm ci",
      "Fresh objdir and compiler cache for this release",
      "The tag matches surfer.json's version",
      "Disk guard (a full build and its swap file need about 42 GB)",
      "Swap file (16 GB)",
      "Firefox source (surfer.json), verified and freshly extracted",
      "Safe Browsing key file",
      "Import patches and our sources",
      "Fix the build ID for every mach call",
      "Build",
      "Smoke check",
      "Package with mach (dist/vimma-<firefox>.en-US.linux-x86_64.tar.xz)",
      "Delete the Safe Browsing key file",
      "MAR tools for the package and mar jobs",
      "actions/upload-artifact",
      "SBOM (CycloneDX), checked against the official 1.6 schema",
      "Stop the release compiler cache",
      "actions/upload-artifact",
    ]);
    // The one shared step that learns of the profile adds it to the SBOM only for `use`.
    for (const s of off) {
      if (s.name?.startsWith("SBOM")) continue;
      expect(String(s.run ?? ""), s.name).not.toMatch(/PGO|pgo/);
    }
    const sbom = String(named("SBOM (CycloneDX), checked against the official 1.6 schema").run);
    expect(sbom).toContain(
      'if [ "$VIMMA_PGO" = use ]; then pgo=(--pgo-profile "$RUNNER_TEMP/pgo/profile.json"); fi',
    );
    expect(sbom).toContain(
      'node tools/package/sbom.ts --engine engine --out "release/vimma-${TAG#v}.cdx.json" "${pgo[@]}"',
    );
  });

  it("stops at 230 minutes as before, and at 300 for the optimised build", () => {
    // Trial run 52561391690: the optimised compile took 140 minutes where the same commit took
    // 76 without it, and the whole trial job 206 with its 58 minutes of mochitests.
    expect(build["timeout-minutes"]).toBe(
      "${{ vars.RELEASE_PGO_ENABLED == 'true' && 300 || 230 }}",
    );
  });

  it("fetches the profile and pins Rust from the verified source, before any mach call", () => {
    const profile = String(named("Mozilla's PGO profile for this Firefox revision").run);
    expect(profile).toContain(
      'node tools/release/pgo-profile.ts --sourcestamp engine/sourcestamp.txt --out "$RUNNER_TEMP/pgo"',
    );
    expect(profile).toContain('--record "$RUNNER_TEMP/pgo/profile.json"');
    expect(profile).toContain('echo "VIMMA_PGO_PROFILE=$profile" >> "$GITHUB_ENV"');
    const rust = String(named("Rust as Mozilla builds this Firefox").run);
    expect(rust).toContain(
      "node tools/release/rust-toolchain.ts --toolchains engine/taskcluster/kinds/toolchain/rust.yml",
    );
    expect(rust).toContain(
      'rustup toolchain install "$version" --profile minimal --no-self-update',
    );
    expect(rust).toMatch(/\*\) echo "::error::[^\n]*exit 1/);
    expect(rust).toContain('echo "RUSTUP_TOOLCHAIN=$version" >> "$GITHUB_ENV"');
    expect(rust).not.toMatch(/curl|wget|\| *(ba)?sh/);
    for (const name of [
      "Mozilla's PGO profile for this Firefox revision",
      "Rust as Mozilla builds this Firefox",
    ]) {
      expect(at(name), name).toBeGreaterThan(firstRun("tools/upstream/firefox-source.sh"));
      expect(at(name), name).toBeLessThan(firstRun("npm run import"));
    }
  });

  it("fails unless configure itself took the pinned Rust", () => {
    const run = String(named("Configure used the pinned Rust").run);
    expect(run).toContain('"$MOZ_OBJDIR/config.log"');
    expect(run).toContain('"$MOZ_OBJDIR/config.status"');
    expect(run).toContain('"$RUSTUP_TOOLCHAIN"');
    expect(run).toContain("exit 1");
    expect(at("Configure used the pinned Rust")).toBeGreaterThan(at("Build"));
    expect(at("Configure used the pinned Rust")).toBeLessThan(firstRun("./mach package"));
  });

  it.each([
    ["the check's own line", "INFO: checking rustc version... 1.95.0\n", "1.95.0", 0],
    [
      "the line after the rustc call",
      "INFO: checking rustc version... \nDEBUG: Executing: `rustc --version --verbose`\nINFO: 1.95.0\n",
      "1.95.0",
      0,
    ],
    [
      "a newer rustc in config.log",
      "INFO: checking rustc version... \nDEBUG: Executing: `rustc`\nINFO: 1.100.1\nINFO: checking cargo version... \n",
      "1.95.0",
      1,
    ],
    ["a newer rustc in config.status", "INFO: checking rustc version... 1.95.0\n", "1.100.1", 1],
    ["no rustc check in config.log", "INFO: checking cargo version... 1.95.0\n", "1.95.0", 1],
  ])("the Rust check reads configure's answer from %s", (_label, log, status, code) => {
    const objdir = tempDir("vimma-objdir-");
    writeFileSync(join(objdir, "config.log"), `DEBUG: x\n${log}INFO: checking cargo version... \n`);
    writeFileSync(
      join(objdir, "config.status"),
      `substs = [\n    'RUSTC_COMMIT': 'x',\n    'RUSTC_VERSION': '${status}',\n]\n`,
    );
    const r = spawnSync("bash", ["-e", "-c", String(named("Configure used the pinned Rust").run)], {
      env: { PATH: process.env.PATH, MOZ_OBJDIR: objdir, RUSTUP_TOOLCHAIN: "1.95.0" },
      encoding: "utf8",
    });
    expect(r.status, r.stdout + r.stderr).toBe(code);
  });

  it("records the jar log from the package, packages again and checks it while the key is there", () => {
    const order = [
      "Package with mach (dist/vimma-<firefox>.en-US.linux-x86_64.tar.xz)",
      "Jar log from a start of the package",
      "Package again with the jar log",
      "Check the optimised package",
      "Delete the Safe Browsing key file",
    ].map(at);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const jarlog = String(named("Jar log from a start of the package").run);
    expect(jarlog).toMatch(/xvfb-run -a [^\n]*node tools\/release\/jarlog-run\.ts/);
    expect(jarlog).toContain('--binary "$unpacked/vimma/vimma"');
    expect(jarlog).toContain('--log "$MOZ_OBJDIR/jarlog/en-US.log"');
    const again = String(named("Package again with the jar log").run);
    expect(again).toContain("(cd engine && ./mach package)");
    expect(again).toContain("rm -rf release && mkdir release");
    // The same MOZ_BUILD_DATE: binary and application.ini still name one build ID (#563).
    expect(again).toContain(
      'node tools/release/build-id.ts --binary "$unpacked/vimma/vimma" --ini "$unpacked/vimma/application.ini"',
    );
    const check = String(named("Check the optimised package").run);
    expect(check).toContain('pgo-checks.ts buildconfig --dir "$unpacked/vimma" --expect use');
    expect(check).toContain(
      'pgo-checks.ts jar-order --log "$MOZ_OBJDIR/jarlog/en-US.log" --dir "$unpacked/vimma"',
    );
    expect(check).toContain("release/vimma-*.en-US.linux-x86_64.tar.xz");
  });

  it("MOZ_BUILD_DATE is set before the first mach call and never again", () => {
    const sets = steps.filter((s) => String(s.run ?? "").includes("MOZ_BUILD_DATE="));
    expect(sets).toHaveLength(1);
    expect(steps.indexOf(sets[0] as Step)).toBeLessThan(at("Build"));
    expect(JSON.stringify(build.env)).not.toContain("MOZ_BUILD_DATE");
  });

  it("the build job's uploads are unchanged", () => {
    const uploads = steps.filter((s) => s.uses?.startsWith("actions/upload-artifact@"));
    const shipped = uploads.filter((s) => s.if !== PGO_ONLY);
    expect(shipped.map((s) => [s.with?.name, s.with?.path])).toEqual([
      ["mar-tools", "mar-tools/"],
      ["build", "release/"],
    ]);
    // The profile record and the jar log are kept with the run (spec, "Reproducibility"), as an
    // artifact that no later job downloads, so no release asset changes.
    const kept = named("Keep the profile record and the jar log");
    expect(kept.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
    expect(kept.with?.name).toBe("pgo");
    expect(String(kept.with?.path)).not.toContain("release/");
    // Every download names one artifact, and none names this one: no pattern, no merge, no
    // unnamed download that would fetch every artifact of the run into a signing job.
    for (const [id, job] of Object.entries(doc.jobs)) {
      for (const s of job.steps ?? []) {
        if (!s.uses?.startsWith("actions/download-artifact@")) continue;
        expect(typeof s.with?.name, `${id}: ${s.name}`).toBe("string");
        expect(s.with?.name, id).not.toBe("pgo");
        expect(s.with?.pattern, id).toBeUndefined();
        expect(s.with?.["merge-multiple"], id).toBeUndefined();
      }
    }
  });
});
