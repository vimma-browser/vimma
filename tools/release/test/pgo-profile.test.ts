import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../../test/temp-dir.ts";
import {
  PROFILE_ARTIFACT,
  TASKCLUSTER,
  checkEntries,
  fetchProfile,
  profileRecord,
  profileSha256,
  sourceRevision,
} from "../pgo-profile.ts";

// docs/specs/release-pgo-lto.md, decisions 9 and 12 and behaviour 6: the release build's profile
// is Mozilla's published one for the revision the verified source names, fetched from Mozilla's
// Taskcluster and checked against the SHA-256 in that task's chain-of-trust file, as mach checks
// a bootstrapped toolchain; nothing else in the archive is used.

const REVISION = "b9752a64d66f3a56ba7c6ae2811da23650f41a50";
const TASK = "VkfD00XEShqLrI2L0rEoFg";
const SOURCESTAMP = `20261218144139\nhttps://hg.mozilla.org/releases/mozilla-release/rev/${REVISION}\n`;
const STORAGE = "https://firefoxci.taskcluster-artifacts.net/VkfD00XEShqLrI2L0rEoFg/0/x";
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** A profdata.tar.xz holding `files` (name to content), with symlinks for `links`. */
function archive(files: Record<string, string>, links: Record<string, string> = {}) {
  const dir = tempDir("vimma-pgo-archive-");
  const src = join(dir, "src");
  mkdirSync(src);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(src, name), content);
  for (const [name, target] of Object.entries(links)) symlinkSync(target, join(src, name));
  const out = join(dir, "profdata.tar.xz");
  const names = [...Object.keys(files), ...Object.keys(links)];
  const r = spawnSync("tar", ["-cJf", out, "-C", src, ...names]);
  expect(r.status, String(r.stderr)).toBe(0);
  return readFileSync(out);
}

const GOOD = () => archive({ "merged.profdata": "profile bytes", "en-US.log": "omni.ja x\n" });

/** Mozilla's chain-of-trust file for a profile task, as firefox-ci-tc serves it. */
function cot(
  data: Buffer,
  { taskId = TASK, revision = REVISION, artifact = PROFILE_ARTIFACT } = {},
): unknown {
  return {
    chainOfTrustVersion: 1,
    taskId,
    runId: 0,
    artifacts: {
      [artifact]: { sha256: sha256(data) },
      "public/build/profile-run-1.log": { sha256: "0".repeat(64) },
    },
    task: { payload: { env: { MOZ_SOURCE_CHANGESET: revision } } },
  };
}

/**
 * A fetch that answers Taskcluster's index, the task's chain-of-trust file and its profile, and
 * records every URL asked for.
 */
function taskcluster(data: Buffer, chain: unknown, { redirects = [STORAGE] } = {}) {
  const asked: string[] = [];
  const fetch = async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    asked.push(url);
    // Every hop is the caller's to follow, so each can be checked.
    expect(init?.redirect).toBe("manual");
    const ok = (body: BodyInit) => new Response(body, { status: 200 });
    const index = `${TASKCLUSTER}/api/index/v1/task/gecko.v2.mozilla-release.revision.${REVISION}.firefox.linux64-profile`;
    const artifacts = `${TASKCLUSTER}/api/queue/v1/task/${TASK}/artifacts/`;
    if (url === index) return ok(JSON.stringify({ taskId: TASK, namespace: "x" }));
    if (url === `${artifacts}public/chain-of-trust.json`) return ok(JSON.stringify(chain));
    // The queue redirects an artifact to its storage, as firefox-ci-tc does, through each hop.
    const hops = [`${artifacts}${PROFILE_ARTIFACT}`, ...redirects];
    const at = hops.indexOf(url);
    if (at >= 0 && at < hops.length - 1) {
      return new Response(null, { status: 303, headers: { location: hops[at + 1] ?? "" } });
    }
    if (at === hops.length - 1) return ok(new Uint8Array(data));
    return new Response("not found", { status: 404 });
  };
  return { fetch, asked };
}

const quiet = () => {};

describe("tools/release/pgo-profile.ts", () => {
  it("reads the Firefox revision from the source tarball's sourcestamp.txt", () => {
    expect(sourceRevision(SOURCESTAMP)).toBe(REVISION);
    expect(() => sourceRevision("20261218144139\n")).toThrow(/sourcestamp/);
    expect(() =>
      sourceRevision("1\nhttps://hg.mozilla.org/releases/mozilla-release/rev/abc\n"),
    ).toThrow(/sourcestamp/);
  });

  it("takes the SHA-256 only from the chain-of-trust file of the task and revision asked for", () => {
    const data = GOOD();
    expect(profileSha256(cot(data), { taskId: TASK, revision: REVISION })).toBe(sha256(data));
    expect(() =>
      profileSha256(cot(data, { taskId: "AAAAAAAAAAAAAAAAAAAAAA" }), {
        taskId: TASK,
        revision: REVISION,
      }),
    ).toThrow(/task/);
    expect(() =>
      profileSha256(cot(data, { revision: "0".repeat(40) }), {
        taskId: TASK,
        revision: REVISION,
      }),
    ).toThrow(/revision/);
  });

  it("a task without profdata.tar.xz is refused", async () => {
    const data = GOOD();
    const chain = cot(data, { artifact: "public/build/other.tar.xz" });
    expect(() => profileSha256(chain, { taskId: TASK, revision: REVISION })).toThrow(
      /profdata\.tar\.xz/,
    );
    const out = tempDir("vimma-pgo-out-");
    const { fetch, asked } = taskcluster(data, chain);
    await expect(fetchProfile({ revision: REVISION, out, fetch, log: quiet })).rejects.toThrow(
      /profdata\.tar\.xz/,
    );
    // Refused before the download.
    expect(asked.some((u) => u.endsWith(PROFILE_ARTIFACT))).toBe(false);
    expect(readdirSync(out)).toEqual([]);
  });

  it("a profile with another SHA-256 is refused", async () => {
    const data = GOOD();
    const other = archive({ "merged.profdata": "another profile" });
    const out = tempDir("vimma-pgo-out-");
    const { fetch } = taskcluster(other, cot(data));
    await expect(fetchProfile({ revision: REVISION, out, fetch, log: quiet })).rejects.toThrow(
      /SHA-256/,
    );
    expect(readdirSync(out)).toEqual([]);
  });

  it("the archive may hold only merged.profdata and en-US.log", async () => {
    expect(() => checkEntries(["merged.profdata", "en-US.log"])).not.toThrow();
    expect(() => checkEntries(["merged.profdata"])).not.toThrow();
    for (const names of [
      ["en-US.log"],
      ["merged.profdata", "en-US.log", "run.sh"],
      ["./merged.profdata"],
      ["merged.profdata", "../merged.profdata"],
      ["merged.profdata", "merged.profdata"],
      [],
    ]) {
      expect(() => checkEntries(names), names.join(",")).toThrow(/archive/);
    }
    for (const data of [
      archive({ "merged.profdata": "p", "default.profraw": "r" }),
      archive({ "en-US.log": "l" }),
      archive({}, { "merged.profdata": "/etc/passwd" }),
    ]) {
      const out = tempDir("vimma-pgo-out-");
      const { fetch } = taskcluster(data, cot(data));
      await expect(fetchProfile({ revision: REVISION, out, fetch, log: quiet })).rejects.toThrow(
        /archive|merged\.profdata/,
      );
      expect(readdirSync(out)).toEqual([]);
    }
  });

  it("fetches the checked profile from Mozilla's Taskcluster over HTTPS and keeps only merged.profdata", async () => {
    const data = GOOD();
    const out = tempDir("vimma-pgo-out-");
    const { fetch, asked } = taskcluster(data, cot(data));
    const lines: string[] = [];
    const r = await fetchProfile({ revision: REVISION, out, fetch, log: (l) => lines.push(l) });
    expect(r).toEqual({
      taskId: TASK,
      sha256: sha256(data),
      profile: join(out, "merged.profdata"),
    });
    expect(readFileSync(r.profile, "utf8")).toBe("profile bytes");
    expect(readdirSync(out)).toEqual(["merged.profdata"]);
    for (const url of asked) {
      expect(url.startsWith(`${TASKCLUSTER}/api/`) || url === STORAGE, url).toBe(true);
    }
    // Decision 9: the log names the task and the hash, so the release records its input.
    expect(lines.join("\n")).toContain(TASK);
    expect(lines.join("\n")).toContain(sha256(data));
  });

  it("follows a redirect only over HTTPS and only to Taskcluster's storage, at every hop", async () => {
    const data = GOOD();
    for (const redirects of [
      ["http://firefoxci.taskcluster-artifacts.net/x"],
      // A plain-HTTP hop in the middle of the chain, even when the last one is HTTPS.
      ["http://firefoxci.taskcluster-artifacts.net/x", STORAGE],
      ["https://example.com/profdata.tar.xz"],
      ["https://taskcluster-artifacts.net.example.com/x"],
    ]) {
      const out = tempDir("vimma-pgo-out-");
      const { fetch, asked } = taskcluster(data, cot(data), { redirects });
      await expect(
        fetchProfile({ revision: REVISION, out, fetch, log: quiet }),
        redirects.join(" "),
      ).rejects.toThrow(/redirect/);
      expect(asked).not.toContain(redirects[0]);
      expect(readdirSync(out)).toEqual([]);
    }
    // Two hops on Taskcluster's hosts are fine; more than five are not.
    const out = tempDir("vimma-pgo-out-");
    const two = taskcluster(data, cot(data), { redirects: [`${STORAGE}?a`, STORAGE] });
    await expect(
      fetchProfile({ revision: REVISION, out, fetch: two.fetch, log: quiet }),
    ).resolves.toMatchObject({ taskId: TASK });
    const loop = taskcluster(data, cot(data), {
      redirects: Array.from({ length: 6 }, (_, i) => `${STORAGE}?${i}`),
    });
    await expect(
      fetchProfile({
        revision: REVISION,
        out: tempDir("vimma-pgo-out-"),
        fetch: loop.fetch,
        log: quiet,
      }),
    ).rejects.toThrow(/redirects/);
  });

  it("refuses a revision that has no profile task", async () => {
    const out = tempDir("vimma-pgo-out-");
    const { fetch } = taskcluster(GOOD(), {});
    await expect(
      fetchProfile({ revision: "0".repeat(40), out, fetch, log: quiet }),
    ).rejects.toThrow(/no profile task/);
  });

  it("writes the record the release's SBOM names the profile by", async () => {
    // Decision 9: the task, the revision and the archive's SHA-256, from the checked fetch.
    const data = GOOD();
    const out = tempDir("vimma-pgo-out-");
    const { fetch } = taskcluster(data, cot(data));
    const r = await fetchProfile({ revision: REVISION, out, fetch, log: quiet });
    expect(profileRecord(r, REVISION)).toEqual({
      taskId: TASK,
      revision: REVISION,
      artifact: PROFILE_ARTIFACT,
      sha256: sha256(data),
    });
  });
});
