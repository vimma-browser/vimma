#!/usr/bin/env node
/**
 * CycloneDX 1.6 JSON SBOM for a Vimma release (spec m6-packaging), from the source tree: Vimma,
 * Firefox, every crates.io/git package in engine/Cargo.lock (licence from the vendored
 * Cargo.toml) and every moz.yaml `origin` (the C/C++ libraries Mozilla vendors). It lists what
 * the tree vendors, a superset of what the binary links. No dependency: scanners such as syft
 * read installed package metadata, which a Firefox build does not have.
 *
 * Usage: node tools/package/sbom.ts [--engine engine] [--repo vimma-browser/vimma]
 *          [--pgo-profile <profile.json>] --out <file>
 *
 * --pgo-profile: the record tools/release/pgo-profile.ts --record wrote for an optimised build
 * (docs/specs/release-pgo-lto.md, decision 9); the SBOM then names that compiler profile too.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { REPO } from "../repo.ts";

export type CargoPackage = { name: string; version: string; source?: string; checksum?: string };
export type MozYaml = {
  name: string;
  url?: string;
  release?: string;
  revision?: string;
  licenses: string[];
};
export type License =
  { license: { id: string } } | { license: { name: string } } | { expression: string };
export type Component = {
  type: string;
  "bom-ref": string;
  name: string;
  version?: string;
  purl?: string;
  group?: string;
  hashes?: { alg: string; content: string }[];
  licenses?: License[];
  externalReferences?: { type: string; url: string }[];
  properties?: { name: string; value: string }[];
  components?: Component[];
};

/**
 * The `[[package]]` tables of a Cargo.lock (flat string keys only; dependencies are skipped).
 */
export function parseCargoLock(text: string): CargoPackage[] {
  const packages: CargoPackage[] = [];
  for (const block of text.split(/^\[\[package\]\]$/m).slice(1)) {
    const fields: Record<string, string> = {};
    for (const match of block.matchAll(/^(name|version|source|checksum) = "([^"]*)"$/gm)) {
      fields[match[1] ?? ""] = match[2] ?? "";
    }
    if (!fields.name || !fields.version) continue;
    const pkg: CargoPackage = { name: fields.name, version: fields.version };
    if (fields.source) pkg.source = fields.source;
    if (fields.checksum) pkg.checksum = fields.checksum;
    packages.push(pkg);
  }
  return packages;
}

/** @param value a YAML scalar: strips quotes and a trailing comment */
function scalar(value: string) {
  const v = value.replace(/\s+#.*$/, "").trim();
  const quoted = /^(["'])(.*)\1$/.exec(v);
  return quoted ? (quoted[2] ?? "") : v;
}

/**
 * The `origin:` block of a moz.yaml (two-space keys, scalar or list licence).
 */
export function parseMozYaml(text: string): MozYaml | null {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => /^origin:\s*$/.test(line));
  if (start < 0) return null;
  const fields: Record<string, string> = {};
  const licenses: string[] = [];
  let inLicenseList = false;
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line) && !line.startsWith("#")) break; // next top-level key
    const key = /^ {2}([a-z-]+):\s*(.*)$/.exec(line);
    if (key) {
      inLicenseList = false;
      const [, name = "", rest = ""] = key;
      if (name === "license") {
        const value = scalar(rest);
        if (value === "") inLicenseList = true;
        else if (value.startsWith("[")) {
          licenses.push(...value.slice(1, -1).split(",").map(scalar).filter(Boolean));
        } else licenses.push(value);
      } else fields[name] = scalar(rest);
      continue;
    }
    const item = /^ {4,}- (.*)$/.exec(line);
    if (item && inLicenseList) licenses.push(scalar(item[1] ?? ""));
  }
  if (!fields.name) return null;
  const result: MozYaml = { name: fields.name, licenses };
  if (fields.url) result.url = fields.url;
  if (fields.release) result.release = fields.release;
  if (fields.revision) result.revision = fields.revision;
  return result;
}

const SPDX_DIR = new URL("vendor/spdx-license-list-3.24.0/", import.meta.url);
function spdxIds(file: string, list: string, key: string) {
  const data = JSON.parse(readFileSync(new URL(file, SPDX_DIR), "utf8"));
  // lower case -> SPDX's spelling
  const ids = new Map<string, string>();
  for (const entry of data[list]) ids.set(String(entry[key]).toLowerCase(), String(entry[key]));
  return ids;
}
/** SPDX License List 3.24.0, the version CycloneDX 1.6.2's spdx.schema.json enumerates. */
const LICENSE_IDS = spdxIds("licenses.json", "licenses", "licenseId");
const EXCEPTION_IDS = spdxIds("exceptions.json", "exceptions", "licenseExceptionId");

/**
 * A CycloneDX licence entry: an SPDX id in SPDX's own spelling (`libpng` -> `Libpng`), an SPDX
 * expression whose every id is on the list (operators upper-cased; the old `MIT/Apache-2.0` form
 * becomes `MIT OR Apache-2.0`), or else the text as a licence name.
 */
export function canonicalLicense(license: string): License {
  const asName = { license: { name: license } };
  const tokens = license.replace(/\s*\/\s*/g, " OR ").match(/\(|\)|[^\s()]+/g) ?? [];
  const isOperator = (t: string) => /^(or|and|with)$/i.test(t);
  if (!tokens.some(isOperator)) {
    if (tokens.length !== 1) return asName;
    const id = LICENSE_IDS.get(license.toLowerCase());
    return id ? { license: { id } } : asName;
  }
  const out: string[] = [];
  for (const token of tokens) {
    if (token === "(" || token === ")") out.push(token);
    else if (isOperator(token)) out.push(token.toUpperCase());
    else {
      const ids = out.at(-1) === "WITH" ? EXCEPTION_IDS : LICENSE_IDS;
      const id = ids.get(token.toLowerCase());
      if (!id) return asName;
      out.push(id);
    }
  }
  return { expression: out.join(" ").replaceAll("( ", "(").replaceAll(" )", ")") };
}

/**
 * The version of a moz.yaml origin: the revision (a commit) when there is one, else the release
 * without the "(date)." Mozilla's tooling appends.
 */
function mozVersion(origin: MozYaml) {
  if (origin.revision) return origin.revision;
  return (origin.release ?? "")
    .replace(/\s*\(.*\)\.?\s*$/, "")
    .replace(/\.$/, "")
    .trim();
}

/**
 * The smol-toml vimma-core vendors (tools/vendor-smol-toml.ts writes its version in a header).
 */
function vendoredNpm(vimmaRoot: string): Component[] {
  const file = join(vimmaRoot, "packages/vimma-core/src/vendor/smol-toml/smol-toml.mjs");
  if (!existsSync(file)) return [];
  const header = /Vendored for vimma: smol-toml (\S+), generated/.exec(readFileSync(file, "utf8"));
  if (!header?.[1]) throw new Error(`${file}: no "Vendored for vimma: smol-toml <version>" header`);
  const purl = `pkg:npm/smol-toml@${header[1]}`;
  return [
    {
      type: "library",
      "bom-ref": purl,
      name: "smol-toml",
      version: header[1],
      purl,
      // packages/vimma-core/src/vendor/smol-toml/LICENSE
      licenses: [canonicalLicense("BSD-3-Clause")],
    },
  ];
}

/**
 * The licence a vendored crate's Cargo.toml declares (cargo vendor writes `license = "…"`).
 */
function crateLicense(engineDir: string, pkg: CargoPackage): string | undefined {
  for (const dir of [`${pkg.name}-${pkg.version}`, pkg.name]) {
    const toml = join(engineDir, "third_party/rust", dir, "Cargo.toml");
    if (!existsSync(toml)) continue;
    const text = readFileSync(toml, "utf8");
    const version = /^version = "([^"]*)"$/m.exec(text)?.[1];
    if (version && version !== pkg.version) continue;
    return /^license = "([^"]*)"$/m.exec(text)?.[1];
  }
  return undefined;
}

/**
 * Every moz.yaml under the engine, skipping objdirs and VCS dirs.
 */
function findMozYaml(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (/^(obj-.*|\.git|\.hg|node_modules)$/.test(entry.name)) continue;
      found.push(...findMozYaml(join(dir, entry.name)));
    } else if (entry.name === "moz.yaml") found.push(join(dir, entry.name));
  }
  return found.sort();
}

/**
 * vimmaRoot: this repository, for what Vimma itself vendors (smol-toml)
 */
export function buildSbom({
  engineDir,
  config,
  repo,
  vimmaRoot,
  serialNumber,
  timestamp,
}: {
  engineDir: string;
  config: {
    version?: { version?: unknown };
    brands?: Record<string, { release?: { displayVersion?: unknown } }>;
  };
  repo: string;
  vimmaRoot?: string;
  serialNumber?: string;
  timestamp?: string;
}) {
  const version = String(config.brands?.vimma?.release?.displayVersion ?? "");
  const firefox = String(config.version?.version ?? "");
  const mpl = [canonicalLicense("MPL-2.0")];
  const components: Component[] = [
    {
      type: "application",
      "bom-ref": `pkg:generic/mozilla/firefox@${firefox}`,
      group: "mozilla",
      name: "firefox",
      version: firefox,
      purl: `pkg:generic/mozilla/firefox@${firefox}`,
      licenses: mpl,
      externalReferences: [{ type: "website", url: "https://www.mozilla.org/firefox/" }],
    },
  ];
  const lock = join(engineDir, "Cargo.lock");
  for (const pkg of existsSync(lock) ? parseCargoLock(readFileSync(lock, "utf8")) : []) {
    if (!pkg.source) continue; // in-tree crate: part of Firefox
    const purl = `pkg:cargo/${pkg.name}@${pkg.version}`;
    const component: Component = {
      type: "library",
      "bom-ref": `${purl}#${pkg.source}`,
      name: pkg.name,
      version: pkg.version,
      purl,
    };
    if (pkg.checksum) component.hashes = [{ alg: "SHA-256", content: pkg.checksum }];
    const license = crateLicense(engineDir, pkg);
    if (license) component.licenses = [canonicalLicense(license)];
    if (pkg.source.startsWith("git+")) {
      component.externalReferences = [{ type: "vcs", url: pkg.source.slice(4) }];
    }
    components.push(component);
  }
  for (const file of findMozYaml(engineDir)) {
    const origin = parseMozYaml(readFileSync(file, "utf8"));
    if (!origin) continue;
    const ver = mozVersion(origin);
    const purl = `pkg:generic/${encodeURIComponent(origin.name)}${ver ? `@${encodeURIComponent(ver)}` : ""}`;
    const component: Component = {
      type: "library",
      "bom-ref": `${purl}#${file.slice(engineDir.length + 1)}`,
      name: origin.name,
      purl,
    };
    if (ver) component.version = ver;
    if (origin.licenses.length)
      component.licenses = origin.licenses.map((l) => canonicalLicense(l));
    if (origin.url) component.externalReferences = [{ type: "website", url: origin.url }];
    components.push(component);
  }
  if (vimmaRoot) components.push(...vendoredNpm(vimmaRoot));
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    serialNumber: serialNumber ?? `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: timestamp ?? new Date().toISOString().replace(/\.\d+Z$/, "Z"),
      tools: { components: [{ type: "application", name: "tools/package/sbom.ts" }] },
      component: {
        type: "application",
        "bom-ref": `pkg:github/${repo}@v${version}`,
        name: "vimma",
        version,
        purl: `pkg:github/${repo}@v${version}`,
        licenses: mpl,
        externalReferences: [{ type: "vcs", url: `https://github.com/${repo}` }],
      },
      properties: [
        {
          name: "vimma:sbom:scope",
          value:
            "Components vendored in the Firefox source tree (Cargo.lock, moz.yaml): a superset of what the binary links, test-only crates included.",
        },
      ],
    },
    components,
  };
}

/**
 * The release SBOM with vimma-ctl, which every package ships next to the browser (#516; spec
 * ship-vimma-ctl): the component ctl-notices.ts wrote in release.yml's ctl job, with the
 * libraries its toolchain linked into it as its own components. The SBOM is built where the
 * engine tree is and the binary where its toolchain is, so release.yml's package job joins them.
 * @returns a new SBOM; `bom` is unchanged
 */
export function addCtlComponent<T extends ReturnType<typeof buildSbom>>(bom: T, ctl: Component): T {
  if (ctl.name !== "vimma-ctl") throw new Error(`not vimma-ctl's component: ${ctl.name}`);
  const version = bom.metadata.component.version;
  if (ctl.version !== version) {
    throw new Error(`vimma-ctl ${ctl.version} is not this release's version ${version}`);
  }
  if (bom.components.some((c) => c.name === "vimma-ctl")) {
    throw new Error("the SBOM already lists vimma-ctl");
  }
  const properties = bom.metadata.properties.map((p) =>
    p.name === "vimma:sbom:scope"
      ? {
          ...p,
          value: `${p.value} Also vimma-ctl, as built, with the libraries its toolchain linked into it.`,
        }
      : p,
  );
  return {
    ...bom,
    metadata: { ...bom.metadata, properties },
    components: [...bom.components, ctl],
  };
}

/**
 * What tools/release/pgo-profile.ts fetches, repeated here rather than imported: tools/package
 * runs in the browser jobs and tools/release does not (tools/ci/docs-only.ts); sbom.test.ts
 * checks that the two agree.
 */
export const PGO = {
  taskcluster: "https://firefox-ci-tc.services.mozilla.com",
  artifact: "public/build/profdata.tar.xz",
  revision: /^[0-9a-f]{40}$/,
  taskId: /^[A-Za-z0-9_-]{22}$/,
} as const;

/**
 * The release SBOM with the compiler profile an optimised build used (spec release-pgo-lto,
 * decision 9): Mozilla's profile for the pinned Firefox revision, by its Taskcluster task and the
 * SHA-256 that task's chain-of-trust file lists, so the release names every input it was built
 * from. `record` is what pgo-profile.ts --record wrote; it is checked, not trusted.
 * @returns a new SBOM; `bom` is unchanged
 */
export function addPgoProfile<T extends ReturnType<typeof buildSbom>>(bom: T, record: unknown): T {
  const r = (record ?? {}) as Record<string, unknown>;
  const field = (name: string, pattern: RegExp) => {
    const value = r[name];
    if (typeof value !== "string" || !pattern.test(value)) {
      throw new Error(`the profile record's ${name} is not valid: ${JSON.stringify(value)}`);
    }
    return value;
  };
  const taskId = field("taskId", PGO.taskId);
  const revision = field("revision", PGO.revision);
  if (r.artifact !== PGO.artifact) {
    throw new Error(`the profile record's artifact is not ${PGO.artifact}`);
  }
  const sha256 = field("sha256", /^[0-9a-f]{64}$/);
  if (bom.components.some((c) => c["bom-ref"] === "mozilla:linux64-profile")) {
    throw new Error("the SBOM already lists a PGO profile");
  }
  const profile: Component = {
    type: "data",
    "bom-ref": "mozilla:linux64-profile",
    group: "mozilla",
    name: "linux64-profile",
    version: revision,
    hashes: [{ alg: "SHA-256", content: sha256 }],
    externalReferences: [
      {
        type: "distribution",
        url: `${PGO.taskcluster}/api/queue/v1/task/${taskId}/artifacts/${PGO.artifact}`,
      },
    ],
    properties: [
      { name: "vimma:pgo:task", value: taskId },
      {
        name: "vimma:pgo:use",
        value: "Compiler profile (--enable-profile-use=cross): steers the optimiser, adds no code.",
      },
    ],
  };
  const properties = bom.metadata.properties.map((p) =>
    p.name === "vimma:sbom:scope"
      ? {
          ...p,
          value: `${p.value} Also the compiler profile the build was optimised with.`,
        }
      : p,
  );
  return {
    ...bom,
    metadata: { ...bom.metadata, properties },
    components: [...bom.components, profile],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      engine: { type: "string", default: "engine" },
      repo: { type: "string", default: REPO },
      out: { type: "string" },
      "pgo-profile": { type: "string" },
    },
  });
  if (!values.out) {
    console.error(
      "usage: sbom.ts [--engine engine] [--repo owner/name] [--pgo-profile <profile.json>] --out <file>",
    );
    process.exit(2);
  }
  const root = new URL("../../", import.meta.url);
  const built = buildSbom({
    engineDir: values.engine ?? "engine",
    repo: values.repo ?? REPO,
    vimmaRoot: fileURLToPath(root),
    config: JSON.parse(readFileSync(new URL("surfer.json", root), "utf8")),
  });
  const pgo = values["pgo-profile"];
  const bom = pgo ? addPgoProfile(built, JSON.parse(readFileSync(pgo, "utf8"))) : built;
  writeFileSync(values.out, `${JSON.stringify(bom, null, 2)}\n`);
  console.log(`sbom: ${bom.components.length} components -> ${values.out}`);
}
