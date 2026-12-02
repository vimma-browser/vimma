// Issue #16: the third-party code Vimma vendors ships its notice in about:license, which is in
// omni.ja and so in every release artefact (tarball, AppImage, .deb, AUR). The page is Firefox's
// toolkit/content/license.html.mako, rendered with the product-specific blocks that
// src/browser/base/moz-build.patch passes in from our licence/*.html.
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const LICENCE_DIR = "browser/base/content/vimma/licence";
const VENDOR = join(ROOT, "packages/vimma-core/src/vendor");
const SMOL = join(VENDOR, "smol-toml");
const JS_YAML = join(VENDOR, "js-yaml");

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** @param path relative to the repository */
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("about:license notices", () => {
  it("moz-build.patch passes the product-specific licence blocks to license.html, in order", () => {
    // Firefox 158 renders about:license with toolkit/content/gen_license_html.py, which takes the
    // app blocks as extra GENERATED_FILES inputs after app-license.html, in its APP_BLOCKS order:
    // list, body, product name (they were #includesubst DEFINES up to Firefox 157).
    const patch = read("src/browser/base/moz-build.patch");
    const files = ["list.html", "body.html", "product-name.html"];
    const lines = [
      ' "content/overrides/app-license.html",',
      ...files.map((file) => `+    "content/vimma/licence/${file}",`),
    ];
    expect(patch).toContain(lines.join("\n"));
    for (const file of files) {
      expect(existsSync(join(ROOT, "src", LICENCE_DIR, file)), file).toBe(true);
    }
  });

  it("lists smol-toml with its full LICENSE, version, file and that the copy is modified", () => {
    const list = read(`src/${LICENCE_DIR}/list.html`);
    expect(list).toContain('<a href="about:license#smol-toml">');
    const body = read(`src/${LICENCE_DIR}/body.html`);
    expect(body).toContain('<h1><a id="smol-toml"></a>');
    const pre = /<pre>([\s\S]*?)<\/pre>/.exec(body)?.[1] ?? "";
    expect(squash(pre)).toBe(squash(readFileSync(join(SMOL, "LICENSE"), "utf8")));

    const version = /Vendored for vimma: smol-toml (\S+), generated/.exec(
      readFileSync(join(SMOL, "smol-toml.mjs"), "utf8"),
    )?.[1];
    expect(version).toBeTruthy();
    expect(body).toContain(`smol-toml ${version}`);
    expect(body).toContain("chrome://browser/content/vimma/core/vendor/smol-toml/smol-toml.mjs");
    expect(body).toMatch(/modified/);
  });

  it("lists js-yaml with its full LICENSE, version, file and that the copy is modified", () => {
    const list = read(`src/${LICENCE_DIR}/list.html`);
    expect(list).toContain('<a href="about:license#js-yaml">');
    const body = read(`src/${LICENCE_DIR}/body.html`);
    const at = body.indexOf('<h1><a id="js-yaml"></a>');
    expect(at).toBeGreaterThan(-1);
    const entry = body.slice(
      at,
      body.indexOf("<hr", at) === -1 ? undefined : body.indexOf("<hr", at),
    );
    const pre = /<pre>([\s\S]*?)<\/pre>/.exec(entry)?.[1] ?? "";
    expect(squash(pre)).toBe(squash(readFileSync(join(JS_YAML, "LICENSE"), "utf8")));

    const version = /Vendored for vimma: js-yaml (\S+), copied/.exec(
      readFileSync(join(JS_YAML, "js-yaml.mjs"), "utf8"),
    )?.[1];
    expect(version).toBeTruthy();
    expect(entry).toContain(`js-yaml ${version}`);
    expect(entry).toContain("chrome://browser/content/vimma/core/vendor/js-yaml/js-yaml.mjs");
    expect(entry).toMatch(/modified/);
  });

  it("every vendored component in vimma-core has its about:license entry", () => {
    const list = read(`src/${LICENCE_DIR}/list.html`);
    const body = read(`src/${LICENCE_DIR}/body.html`);
    for (const name of readdirSync(VENDOR)) {
      expect(list, name).toContain(`<a href="about:license#${name}">`);
      expect(body, name).toContain(`<h1><a id="${name}"></a>`);
    }
  });

  it("the vendored file's header says it is modified, and the generator writes that line", () => {
    const head = readFileSync(join(SMOL, "smol-toml.mjs"), "utf8").split("\n").slice(0, 40);
    const line = head.find((l) => l.startsWith("// Modified for vimma:"));
    expect(line).toBeTruthy();
    expect(read("tools/vendor-smol-toml.ts")).toContain("// Modified for vimma:");
  });
});
