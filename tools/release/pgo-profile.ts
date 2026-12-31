#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Fetches Mozilla's PGO profile for the Firefox revision a verified source tree names
 * (docs/specs/release-pgo-lto.md, decisions 9 and 12, behaviour 6).
 *
 *   node tools/release/pgo-profile.ts --sourcestamp engine/sourcestamp.txt --out <dir> \
 *       [--record <file.json>]
 *       prints the absolute path of <dir>/merged.profdata on stdout, and the task and the
 *       archive's SHA-256 on stderr; or an ::error:: line and exits 1. --record also writes the
 *       task, the revision and the SHA-256 as JSON (profileRecord), which release.yml's SBOM
 *       names the profile by (decision 9).
 *
 * Mozilla's shippable Linux build gets its profile from a `generate-profile` task that Taskcluster
 * indexes by revision (gecko.v2.mozilla-release.revision.<rev>.firefox.linux64-profile). The
 * archive is checked against the SHA-256 that the task's chain-of-trust file lists for it, the
 * check mach makes on the toolchains --enable-bootstrap fetches from the same Taskcluster; the
 * chain-of-trust file must also name the task the index gave and the revision asked for. The
 * archive must hold merged.profdata and at most Mozilla's jar log beside it, which is not used
 * (decision 4: the jar log comes from a start of Vimma's own package). A revision without a
 * profile task fails: a release is never optimised from another revision's profile.
 *
 * Node built-ins and the system `tar` (with xz) only. Every request goes to TASKCLUSTER over
 * HTTPS, and a redirect is followed only over HTTPS to Taskcluster's artifact storage, hop by hop.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const TASKCLUSTER = "https://firefox-ci-tc.services.mozilla.com";
export const PROFILE_ARTIFACT = "public/build/profdata.tar.xz";
const PROFILE = "merged.profdata";
const ALLOWED = new Set([PROFILE, "en-US.log"]);
/** Mozilla's archive is about 19 MB; anything far larger is not a profile. */
const MAX_BYTES = 256 * 1024 * 1024;
const TIMEOUT_MS = 5 * 60 * 1000;
export const REVISION = /^[0-9a-f]{40}$/;
export const TASK_ID = /^[A-Za-z0-9_-]{22}$/;

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** The 40-hex revision on the source tarball's sourcestamp.txt's repository line. */
export function sourceRevision(sourcestamp: string): string {
  for (const line of sourcestamp.split("\n")) {
    const m = /^https:\/\/hg\.mozilla\.org\/\S+\/rev\/([0-9a-f]{40})$/.exec(line.trim());
    if (m?.[1]) return m[1];
  }
  throw new Error("sourcestamp.txt names no Mozilla revision");
}

/**
 * The SHA-256 that the chain-of-trust file of `taskId` lists for PROFILE_ARTIFACT, after
 * checking that the file is that task's and was made for `revision`.
 */
export function profileSha256(cot: unknown, want: { taskId: string; revision: string }): string {
  const c = (cot ?? {}) as {
    taskId?: unknown;
    artifacts?: Record<string, { sha256?: unknown } | undefined>;
    task?: { payload?: { env?: Record<string, unknown> } };
  };
  if (c.taskId !== want.taskId) {
    throw new Error(`the chain-of-trust file is for task ${String(c.taskId)}, not ${want.taskId}`);
  }
  const built = c.task?.payload?.env?.MOZ_SOURCE_CHANGESET;
  if (built !== want.revision) {
    throw new Error(`the profile task built revision ${String(built)}, not ${want.revision}`);
  }
  const sha = c.artifacts?.[PROFILE_ARTIFACT]?.sha256;
  if (typeof sha !== "string" || !/^[0-9a-f]{64}$/.test(sha)) {
    throw new Error(`the chain-of-trust file lists no SHA-256 for ${PROFILE_ARTIFACT}`);
  }
  return sha;
}

/** Fails unless the archive holds merged.profdata and at most Mozilla's en-US.log, once each. */
export function checkEntries(names: string[]): void {
  const seen = new Set<string>();
  for (const name of names) {
    if (!ALLOWED.has(name) || seen.has(name)) {
      throw new Error(`the profile archive holds '${name}'; only ${[...ALLOWED].join(" and ")}`);
    }
    seen.add(name);
  }
  if (!seen.has(PROFILE)) throw new Error(`the profile archive holds no ${PROFILE}`);
}

/** Hosts a request or a redirect may reach: the queue and its artifact storage. */
const HOSTS = [
  /^firefox-ci-tc\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.taskcluster-artifacts\.net$/,
];
const MAX_REDIRECTS = 5;

/**
 * GET with every redirect followed here, so each hop is checked: HTTPS, and a Taskcluster host.
 * fetch's own following would let a plain-HTTP hop in the middle of the chain pass unseen.
 */
async function get(fetch: Fetch, start: string): Promise<Response> {
  let url = start;
  for (let hop = 0; ; hop++) {
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status < 300 || res.status > 399) return res;
    if (hop >= MAX_REDIRECTS) throw new Error(`${start}: more than ${MAX_REDIRECTS} redirects`);
    const next = new URL(res.headers.get("location") ?? "", url);
    if (next.protocol !== "https:" || !HOSTS.some((h) => h.test(next.hostname))) {
      throw new Error(`${start}: refused a redirect to ${next.href} (HTTPS to Taskcluster only)`);
    }
    url = next.href;
  }
}

async function json(fetch: Fetch, url: string): Promise<unknown> {
  const res = await get(fetch, url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

/** The body, refused past MAX_BYTES, with its SHA-256. */
async function body(res: Response): Promise<{ data: Buffer; sha256: string }> {
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) throw new Error(`the profile archive is ${declared} bytes`);
  const chunks: Buffer[] = [];
  let size = 0;
  const hash = createHash("sha256");
  const reader = res.body?.getReader();
  if (!reader) throw new Error("the profile archive has no body");
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) throw new Error(`the profile archive is over ${MAX_BYTES} bytes`);
    hash.update(value);
    chunks.push(Buffer.from(value));
  }
  return { data: Buffer.concat(chunks), sha256: hash.digest("hex") };
}

function tar(args: string[]): string {
  const r = spawnSync("tar", args, { encoding: "utf8", maxBuffer: 1024 * 1024 });
  if (r.status !== 0) throw new Error(`tar ${args[0]} failed: ${r.stderr || r.error}`);
  return r.stdout;
}

/**
 * Finds, fetches and checks the profile of `revision`, and leaves merged.profdata alone in `out`.
 * On any failure `out` is left as it was.
 */
export async function fetchProfile({
  revision,
  out,
  fetch = globalThis.fetch,
  log = (line: string) => console.error(line),
}: {
  revision: string;
  out: string;
  fetch?: Fetch;
  log?: (line: string) => void;
}): Promise<{ taskId: string; sha256: string; profile: string }> {
  if (!REVISION.test(revision)) throw new Error(`'${revision}' is not a Mozilla revision`);
  const route = `gecko.v2.mozilla-release.revision.${revision}.firefox.linux64-profile`;
  const indexRes = await get(fetch, `${TASKCLUSTER}/api/index/v1/task/${route}`);
  if (indexRes.status === 404) throw new Error(`no profile task for revision ${revision}`);
  if (!indexRes.ok) throw new Error(`the Taskcluster index answered HTTP ${indexRes.status}`);
  const taskId = ((await indexRes.json()) as { taskId?: unknown }).taskId;
  if (typeof taskId !== "string" || !TASK_ID.test(taskId)) {
    throw new Error(`the Taskcluster index gave no task ID for ${route}`);
  }
  const artifacts = `${TASKCLUSTER}/api/queue/v1/task/${taskId}/artifacts`;
  const cot = await json(fetch, `${artifacts}/public/chain-of-trust.json`);
  const expected = profileSha256(cot, { taskId, revision });

  const res = await get(fetch, `${artifacts}/${PROFILE_ARTIFACT}`);
  if (!res.ok) throw new Error(`${PROFILE_ARTIFACT}: HTTP ${res.status}`);
  const { data, sha256 } = await body(res);
  if (sha256 !== expected) {
    throw new Error(
      `${PROFILE_ARTIFACT} has SHA-256 ${sha256}; task ${taskId}'s chain-of-trust file says ${expected}`,
    );
  }

  const staging = mkdtempSync(join(out, ".pgo-profile-"));
  try {
    const archive = join(staging, "profdata.tar.xz");
    writeFileSync(archive, data);
    checkEntries(tar(["-tJf", archive]).split("\n").filter(Boolean));
    const unpacked = join(staging, "unpacked");
    mkdirSync(unpacked);
    tar(["-xJf", archive, "-C", unpacked, "--no-same-owner", PROFILE]);
    const st = lstatSync(join(unpacked, PROFILE));
    if (!st.isFile() || st.nlink !== 1 || readdirSync(unpacked).length !== 1) {
      throw new Error(`${PROFILE} in the profile archive is not a plain file`);
    }
    const profile = join(out, PROFILE);
    renameSync(join(unpacked, PROFILE), profile);
    log(`PGO profile: task ${taskId}, revision ${revision}`);
    log(`PGO profile: ${PROFILE_ARTIFACT} SHA-256 ${sha256}, as its chain-of-trust file lists`);
    return { taskId, sha256, profile };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** What a release records of the profile it was built with (decision 9; sbom.ts reads it). */
export type ProfileRecord = { taskId: string; revision: string; artifact: string; sha256: string };

export function profileRecord(
  fetched: { taskId: string; sha256: string },
  revision: string,
): ProfileRecord {
  return { taskId: fetched.taskId, revision, artifact: PROFILE_ARTIFACT, sha256: fetched.sha256 };
}

async function main() {
  const { values } = parseArgs({
    options: {
      sourcestamp: { type: "string" },
      out: { type: "string" },
      record: { type: "string" },
    },
  });
  if (!values.sourcestamp || !values.out) {
    throw new Error(
      "usage: pgo-profile.ts --sourcestamp <sourcestamp.txt> --out <dir> [--record <file.json>]",
    );
  }
  const revision = sourceRevision(readFileSync(values.sourcestamp, "utf8"));
  const fetched = await fetchProfile({ revision, out: resolve(values.out) });
  if (values.record) {
    writeFileSync(values.record, `${JSON.stringify(profileRecord(fetched, revision), null, 2)}\n`);
  }
  console.log(fetched.profile);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    // stderr: stdout is the profile's path, which the workflow captures.
    console.error(`::error::${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
