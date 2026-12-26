import { beforeAll, describe, expect, it } from "vitest";
import {
  PKGBUILD_INSTALL_COMMAND as CORE_PKGBUILD_INSTALL_COMMAND,
  installTypeFrom,
  updateSteps,
} from "../../../packages/vimma-core/src/updates/updates.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  appRun,
  artifactNames,
  checkDesktopEntry,
  debControl,
  debVersion,
  desktopEntry,
  ICON_SIZES,
  LAUNCHER,
  packageRelease,
  parseIni,
  pkgbuild,
  PKGBUILD_INSTALL_COMMAND,
  IDENTITY_REGEXP,
  RUNTIME_RELEASE,
  thirdPartyNotes,
  updatingNotes,
  readAppIni,
  releaseVersion,
  rpmSpec,
  rpmVersion,
  sha256sums,
  srcinfo,
  type InstallSource,
} from "../package.ts";
import { defined } from "../../test/defined.ts";
import { isolateTmp, tempDir } from "../../test/temp-dir.ts";

const BRAND_DIR = fileURLToPath(new URL("../../../configs/branding/vimma/", import.meta.url));
const MAINTAINER = "Test Maintainer <test@example.invalid>";
const REPO = "vimma-browser/vimma";

/**
 * The Markdown files these tests read, as literal URLs so tools/ci/docs-only.mjs's check finds
 * this file among the tests a docs-only pull request runs.
 */
const DOCS: Record<string, URL> = {
  "README.md": new URL("../../../README.md", import.meta.url),
  "docs/guide.md": new URL("../../../docs/guide.md", import.meta.url),
  "docs/runbook/ci-release-packages.md": new URL(
    "../../../docs/runbook/ci-release-packages.md",
    import.meta.url,
  ),
  "docs/specs/m6-packaging.md": new URL("../../../docs/specs/m6-packaging.md", import.meta.url),
  "docs/specs/m6a-updater.md": new URL("../../../docs/specs/m6a-updater.md", import.meta.url),
  ".github/workflows/aur.yml": new URL("../../../.github/workflows/aur.yml", import.meta.url),
  ".github/workflows/homebrew.yml": new URL(
    "../../../.github/workflows/homebrew.yml",
    import.meta.url,
  ),
};

const has = (cmd: string) => spawnSync("sh", ["-c", `command -v ${cmd}`]).status === 0;
const mode = (path: string) => statSync(path).mode & 0o777;
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
/**
 * Asserts two files are byte-identical by digest. toEqual on Buffers deep-compares byte by byte:
 * on the ~560 KB of icons below that took seconds under a loaded coverage run (#200).
 */
const expectSameBytes = (actual: string, expected: string) =>
  expect(sha256(readFileSync(actual)), `${actual} = ${expected}`).toBe(
    sha256(readFileSync(expected)),
  );

const surfer = (display: string | undefined, firefox: string = "157.0.1") => ({
  version: { product: "firefox", version: firefox },
  brands: { vimma: { release: { displayVersion: display } } },
});

const APP_INI = `#filter substitution
[App]
Vendor=Vimma
Name=Vimma
RemotingName=vimma-vimma
Version=157.0.1
BuildID=20261009000000
ID={ec8030f7-c20a-464f-9b0e-13a3a9e97384}

[Gecko]
MinVersion=157.0.1
MaxVersion=157.0.1
`;

/**
 * A fake `./mach package` tarball: one top-level vimma/ dir, as the real one.
 *   `extra`: more files under vimma/, path → content
 * @param dir where to build it (default: a temp dir removed after the test)
 * @returns the tarball's path
 */
function fakeMachTarball(
  {
    name = "Vimma",
    omit,
    extra = {},
  }: { name?: string; omit?: string; extra?: Record<string, string> } = {},
  dir: string = tempDir("vimma-fake-dist-"),
): string {
  const app = join(dir, "vimma");
  mkdirSync(join(app, "browser/chrome/icons/default"), { recursive: true });
  const files: Record<string, [string, number]> = {
    vimma: ['#!/bin/sh\necho "Vimma Vimma 0.1.0"\n', 0o755],
    "vimma-bin": ['#!/bin/sh\necho "Vimma Vimma 0.1.0"\n', 0o755],
    "application.ini": [APP_INI.replace("Name=Vimma", `Name=${name}`), 0o644],
    "libxul.so": ["not really an ELF\n", 0o755],
    "omni.ja": ["zip\n", 0o644],
  };
  for (const [path, content] of Object.entries(extra)) files[path] = [content, 0o644];
  for (const size of [16, 32, 48, 64, 128]) {
    files[`browser/chrome/icons/default/default${size}.png`] = [`png ${size}\n`, 0o644];
  }
  for (const [path, [content, perm]] of Object.entries(files)) {
    if (path === omit) continue;
    writeFileSync(join(app, path), content);
    chmodSync(join(app, path), perm);
  }
  const tarball = join(dir, "vimma-157.0.1.en-US.linux-x86_64.tar.xz");
  execFileSync("tar", ["-cJf", tarball, "-C", dir, "vimma"]);
  return tarball;
}

/** The notices ctl-notices.ts writes for the static Linux vimma-ctl (#516). */
const CTL_LICENSE_FILES = [
  "README.txt",
  "licenses/MIT.txt",
  "musl-COPYRIGHT",
  "rust-std-COPYRIGHT.html",
];

/**
 * A vimma-ctl stand-in and its notices, as release.yml's ctl job builds them (spec
 * ship-vimma-ctl, #516).
 * @param dir where to put them (default: a temp dir removed after the test)
 * @param options a notices file to leave out
 * @returns their paths
 */
function fakeCtl(
  dir: string = tempDir("vimma-fake-ctl-"),
  { omit }: { omit?: string } = {},
): { ctl: string; ctlLicenses: string } {
  const ctl = join(dir, "vimma-ctl");
  writeFileSync(ctl, '#!/bin/sh\necho "vimma-ctl 0.1.0 (protocol 2)"\n');
  chmodSync(ctl, 0o755);
  const ctlLicenses = join(dir, "vimma-ctl-licenses");
  mkdirSync(join(ctlLicenses, "licenses"), { recursive: true });
  for (const file of CTL_LICENSE_FILES) {
    if (file !== omit) writeFileSync(join(ctlLicenses, file), `${file}\n`);
  }
  return { ctl, ctlLicenses };
}

/**
 * An appimagetool stand-in: records its arguments and ARCH, writes the output file.
 * @param dir where to put it (default: a temp dir removed after the test)
 */
function fakeAppimagetool(dir: string = tempDir("vimma-fake-tool-")): {
  tool: string;
  log: string;
} {
  const tool = join(dir, "appimagetool");
  const log = join(dir, "args.log");
  writeFileSync(
    tool,
    `#!/bin/sh\necho "ARCH=$ARCH" > "${log}"\nfor a in "$@"; do echo "$a" >> "${log}"; done\n` +
      `for a in "$@"; do last="$a"; done\nprintf 'fake appimage' > "$last"\nchmod 755 "$last"\n`,
  );
  chmodSync(tool, 0o755);
  return { tool, log };
}

describe("version and names", () => {
  it("takes the release version from surfer.json's displayVersion", () => {
    expect(releaseVersion(surfer("0.3.1"))).toBe("0.3.1");
  });

  it("accepts the matching tag and refuses any other", () => {
    expect(releaseVersion(surfer("0.3.1"), "v0.3.1")).toBe("0.3.1");
    expect(() => releaseVersion(surfer("0.3.1"), "v0.3.2")).toThrow(/tag v0\.3\.2.*0\.3\.1/);
    expect(() => releaseVersion(surfer("0.3.1"), "0.3.1")).toThrow(/tag/);
  });

  it.each([[undefined], ["0.1"], ["v0.1.0"], ["0.1.0\n"]])("refuses version %j", (v) => {
    expect(() => releaseVersion(surfer(v))).toThrow(/displayVersion/);
  });

  it("maps a pre-release for dpkg (~ sorts first)", () => {
    expect(debVersion("0.2.0")).toBe("0.2.0");
    expect(debVersion("0.2.0-rc.1")).toBe("0.2.0~rc.1");
  });

  it("maps a pre-release for rpm (~ sorts first there too)", () => {
    expect(rpmVersion("0.2.0")).toBe("0.2.0");
    expect(rpmVersion("0.2.0-rc.1")).toBe("0.2.0~rc.1");
  });

  it("names every artifact after the Vimma version, not Firefox's", () => {
    expect(artifactNames("0.1.0")).toEqual({
      tarball: "vimma-0.1.0-linux-x86_64.tar.xz",
      appimage: "vimma-0.1.0-x86_64.AppImage",
      deb: "vimma_0.1.0_amd64.deb",
      rpm: "vimma-0.1.0-1.x86_64.rpm",
      sbom: "vimma-0.1.0.cdx.json",
      pkgbuild: "PKGBUILD",
      srcinfo: "SRCINFO",
      nix: "vimma.nix",
      checksums: "SHA256SUMS",
    });
  });
});

describe("application.ini", () => {
  it("parses sections and keys, skipping comments and preprocessor lines", () => {
    const ini = parseIni(APP_INI);
    expect(ini.App?.RemotingName).toBe("vimma-vimma");
    expect(ini.Gecko?.MaxVersion).toBe("157.0.1");
  });

  it("reads Name and RemotingName from an app dir", () => {
    const dir = tempDir("vimma-ini-");
    writeFileSync(join(dir, "application.ini"), APP_INI);
    expect(readAppIni(dir)).toEqual({ name: "Vimma", remotingName: "vimma-vimma" });
  });
});

describe("desktop entry", () => {
  const text = desktopEntry({ wmClass: "vimma-vimma" });

  it("launches vimma with a URL, with our icon and the remoting name as WM class", () => {
    expect(text.startsWith("[Desktop Entry]\n")).toBe(true);
    expect(text).toMatch(/^Type=Application$/m);
    expect(text).toMatch(/^Name=Vimma$/m);
    // vimma-open names the app that opened a link (spec workspace-routing).
    expect(text).toMatch(/^Exec=vimma-open %u$/m);
    expect(text).toMatch(/^Icon=vimma$/m);
    expect(text).toMatch(/^StartupWMClass=vimma-vimma$/m);
    expect(text).toMatch(/^Categories=Network;WebBrowser;$/m);
  });

  it("handles web pages and http(s) links, but not mail links", () => {
    const mime = /^MimeType=(.*)$/m.exec(text)?.[1]?.split(";") ?? [];
    for (const type of [
      "text/html",
      "application/xhtml+xml",
      "x-scheme-handler/http",
      "x-scheme-handler/https",
    ]) {
      expect(mime).toContain(type);
    }
    expect(mime).not.toContain("x-scheme-handler/mailto");
    expect(mime).not.toContain("x-scheme-handler/chrome");
  });

  it("passes the structural checks", () => {
    expect(checkDesktopEntry(text)).toEqual([]);
  });

  it("flags a missing key, an unterminated list and an action without a group", () => {
    const broken = text
      .replace(/^Exec=vimma-open %u\n/m, "")
      .replace("Categories=Network;WebBrowser;", "Categories=Network;WebBrowser")
      .replace(/\[Desktop Action new-window\][^[]*/, "");
    const errors = checkDesktopEntry(broken).join("\n");
    expect(errors).toMatch(/Exec/);
    expect(errors).toMatch(/Categories/);
    expect(errors).toMatch(/new-window/);
  });

  // #855: Firefox's GNOME shell service takes MOZ_APP_LAUNCHER as itself and looks for the
  // installed entry whose Exec program, found on PATH, is that exact path; `vimma-open` would be
  // /usr/bin/vimma-open, never the launcher's own path, so it made a userapp- entry instead.
  it("names the installed launcher by its absolute path when given one", () => {
    const installed = desktopEntry({
      wmClass: "vimma-vimma",
      launcher: "/usr/lib/vimma/vimma-open",
    });
    expect(installed).toMatch(/^Exec=\/usr\/lib\/vimma\/vimma-open %u$/m);
    expect(installed.replace(/^Exec=.*$/m, "")).toBe(text.replace(/^Exec=.*$/m, ""));
    expect(checkDesktopEntry(installed)).toEqual([]);
  });

  it("refuses a launcher path that is not absolute or needs quoting in Exec", () => {
    for (const launcher of [
      "vimma-open",
      "./vimma-open",
      "/opt/my vimma/vimma-open",
      '/a"b',
      "/a%u",
      "/a$b",
      "/a\\b",
    ]) {
      expect(() => desktopEntry({ wmClass: "vimma-vimma", launcher }), launcher).toThrow(
        /launcher/,
      );
    }
  });

  it.skipIf(!has("desktop-file-validate"))("passes desktop-file-validate", () => {
    const dir = tempDir("vimma-desktop-");
    writeFileSync(join(dir, "vimma-vimma.desktop"), text);
    writeFileSync(
      join(dir, "installed.desktop"),
      desktopEntry({ wmClass: "vimma-vimma", launcher: "/opt/vimma/vimma-open" }),
    );
    const installed = spawnSync("desktop-file-validate", [join(dir, "installed.desktop")], {
      encoding: "utf8",
    });
    expect(installed.stdout + installed.stderr).toBe("");
    const result = spawnSync("desktop-file-validate", [join(dir, "vimma-vimma.desktop")], {
      encoding: "utf8",
    });
    expect(result.stdout + result.stderr).toBe("");
    expect(result.status).toBe(0);
  });
});

describe("AppRun", () => {
  const script = appRun();
  it("keeps one profile across launches and records the AppImage path", () => {
    expect(script.startsWith("#!/bin/sh\n")).toBe(true);
    expect(script).toMatch(/^export MOZ_LEGACY_PROFILES=1$/m);
    expect(script).toMatch(/MOZ_APP_LAUNCHER="\$APPIMAGE"/);
  });
  it("leaves MOZ_APP_LAUNCHER alone when not started by the AppImage runtime", () => {
    const dir = tempDir("vimma-apprun-");
    mkdirSync(join(dir, "usr/lib/vimma"), { recursive: true });
    writeFileSync(join(dir, "AppRun"), script);
    copyFileSync(LAUNCHER, join(dir, "usr/lib/vimma/vimma-open"));
    chmodSync(join(dir, "usr/lib/vimma/vimma-open"), 0o755);
    writeFileSync(
      join(dir, "usr/lib/vimma/vimma"),
      '#!/bin/sh\necho "launcher=${MOZ_APP_LAUNCHER-unset} legacy=$MOZ_LEGACY_PROFILES"\n',
    );
    chmodSync(join(dir, "AppRun"), 0o755);
    chmodSync(join(dir, "usr/lib/vimma/vimma"), 0o755);
    const env = { PATH: process.env.PATH ?? "" };
    expect(execFileSync(join(dir, "AppRun"), { env, encoding: "utf8" })).toBe(
      "launcher=unset legacy=1\n",
    );
    expect(
      execFileSync(join(dir, "AppRun"), {
        env: { ...env, APPIMAGE: "/x/v.AppImage" },
        encoding: "utf8",
      }),
    ).toBe("launcher=/x/v.AppImage legacy=1\n");
    expect(script).toMatch(/exec "\$HERE\/usr\/lib\/vimma\/vimma-open" "\$1"/);
    expect(script).toMatch(/exec "\$HERE\/usr\/lib\/vimma\/vimma" "\$@"/);
  });
  it("is valid sh", () => {
    expect(spawnSync("sh", ["-n"], { input: script }).status).toBe(0);
  });
  it("sends one link through vimma-open, and flags (desktop actions) straight to vimma", () => {
    const dir = tempDir("vimma-apprun-");
    mkdirSync(join(dir, "usr/lib/vimma"), { recursive: true });
    writeFileSync(join(dir, "AppRun"), script, { mode: 0o755 });
    copyFileSync(LAUNCHER, join(dir, "usr/lib/vimma/vimma-open"));
    chmodSync(join(dir, "usr/lib/vimma/vimma-open"), 0o755);
    // vimma-open hands a link off in its own session (app-routes, decision 9), with no output:
    // the fake vimma writes its arguments to a file, renamed in place once written.
    const out = join(dir, "out");
    writeFileSync(
      join(dir, "usr/lib/vimma/vimma"),
      `#!/bin/sh\necho "$@" > "${out}.tmp"\nmv "${out}.tmp" "${out}"\n`,
      { mode: 0o755 },
    );
    const env = { PATH: process.env.PATH ?? "", VIMMA_OPEN_PPID: "1" };
    const run = (args: string[]) => {
      rmSync(out, { force: true });
      execFileSync(join(dir, "AppRun"), args, { env, encoding: "utf8" });
      for (let i = 0; i < 200 && !existsSync(out); i++) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      }
      return readFileSync(out, "utf8");
    };
    expect(run(["--private-window"])).toBe("--private-window\n");
    expect(run(["--new-window"])).toBe("--new-window\n");
    expect(run(["https://example.com/"])).toBe("https://example.com/\n");
    expect(run([])).toBe("\n");
  });
  // Spec ship-vimma-ctl, behaviour 2: a link named vimma-ctl to the AppImage (its runtime sets
  // $ARGV0) or to an extracted AppRun ($0) runs the shipped vimma-ctl, one argument or many.
  it("runs vimma-ctl when started through a link named vimma-ctl", () => {
    const dir = tempDir("vimma-apprun-");
    mkdirSync(join(dir, "usr/lib/vimma"), { recursive: true });
    writeFileSync(join(dir, "AppRun"), script, { mode: 0o755 });
    writeFileSync(join(dir, "usr/lib/vimma/vimma"), '#!/bin/sh\necho "vimma $*"\n', {
      mode: 0o755,
    });
    writeFileSync(join(dir, "usr/lib/vimma/vimma-open"), '#!/bin/sh\necho "open $*"\n', {
      mode: 0o755,
    });
    writeFileSync(join(dir, "usr/lib/vimma/vimma-ctl"), '#!/bin/sh\necho "ctl $*"\n', {
      mode: 0o755,
    });
    const env = { PATH: process.env.PATH ?? "" };
    const run = (file: string, args: string[], extra: Record<string, string> = {}) =>
      execFileSync(file, args, { env: { ...env, ...extra }, encoding: "utf8" });
    const appRun = join(dir, "AppRun");
    expect(run(appRun, ["mcp"], { ARGV0: "/home/u/.local/bin/vimma-ctl" })).toBe("ctl mcp\n");
    expect(run(appRun, ["--profile", "/p", "state"], { ARGV0: "vimma-ctl" })).toBe(
      "ctl --profile /p state\n",
    );
    const link = join(tempDir("vimma-apprun-link-"), "vimma-ctl");
    symlinkSync(appRun, link);
    expect(run(link, ["mcp"])).toBe("ctl mcp\n");
    expect(run(appRun, ["mcp"], { ARGV0: "/home/u/Apps/vimma-0.1.0-x86_64.AppImage" })).toBe(
      "open mcp\n",
    );
    expect(run(appRun, ["--version"], { ARGV0: "/home/u/bin/vimma" })).toBe("vimma --version\n");
  });
});

describe("Debian control", () => {
  const control = debControl({ version: "0.2.0-rc.1", maintainer: MAINTAINER, installedKiB: 1234 });
  const field = (key: string) => new RegExp(`^${key}: (.*)$`, "m").exec(control)?.[1];

  it("has the binary-package fields dpkg needs", () => {
    expect(field("Package")).toBe("vimma");
    expect(field("Version")).toBe("0.2.0~rc.1");
    expect(field("Architecture")).toBe("amd64");
    expect(field("Maintainer")).toBe(MAINTAINER);
    expect(field("Installed-Size")).toBe("1234");
    expect(field("Section")).toBe("web");
    expect(field("Depends")).toMatch(/libgtk-3-0t64 \| libgtk-3-0/);
    expect(field("Provides")).toBe("gnome-www-browser, www-browser");
    expect(field("Description")).toMatch(/\S/);
    expect(control.endsWith("\n")).toBe(true);
  });

  it("refuses a maintainer without an email", () => {
    expect(() => debControl({ version: "0.1.0", maintainer: "Nobody", installedKiB: 1 })).toThrow(
      /maintainer/i,
    );
  });
});

// Fedora and openSUSE (spec rpm-package): one .rpm for both, built by rpmbuild from a staged
// root as the .deb is by dpkg-deb. Its requirements are the sonames rpmbuild reads from the ELF
// files, which both distributions provide under the same names; the libraries Vimma bundles are
// neither required from the system nor offered to it.
describe("RPM spec", () => {
  const bundled = ["libxul.so", "libnss3.so", "libmozsqlite3.so"];
  const spec = rpmSpec({
    version: "0.2.0-rc.1",
    maintainer: MAINTAINER,
    stage: "/tmp/vimma-package-x/rpm",
    bundled,
  });
  const tag = (key: string) => new RegExp(`^${key}: (.*)$`, "m").exec(spec)?.[1];
  const global = (name: string) => new RegExp(`^%global ${name} (.*)$`, "m").exec(spec)?.[1];
  /**
   * The macro's regex as rpm compiles it: macro expansion turns each `\\` into one backslash.
   */
  const regex = (name: string) => new RegExp((global(name) ?? "").replaceAll("\\\\", "\\"));

  it("has the header tags rpmbuild needs, with the pre-release mapped", () => {
    expect(tag("Name")).toBe("vimma");
    expect(tag("Version")).toBe("0.2.0~rc.1");
    expect(tag("Release")).toBe("1");
    expect(tag("License")).toBe("MPL-2.0");
    expect(tag("URL")).toBe("https://github.com/vimma-browser/vimma");
    expect(tag("Packager")).toBe(MAINTAINER);
    expect(tag("Summary")).toMatch(/\S/);
    expect(spec).toMatch(/^%description\n\S/m);
    expect(spec.endsWith("\n")).toBe(true);
  });

  it("requires the icon theme its icons go into and recommends PulseAudio by soname", () => {
    expect(tag("Requires")).toBe("hicolor-icon-theme");
    expect(tag("Recommends")).toBe("libpulse.so.0()(64bit)");
    expect(tag("Provides")).toBe("webclient");
  });

  it("offers none of the bundled libraries to the system", () => {
    expect(global("__provides_exclude_from")).toBe("^/usr/lib/vimma/");
  });

  it("requires no bundled library from the system, and every other soname", () => {
    const exclude = regex("__requires_exclude");
    expect(exclude.test("libxul.so()(64bit)")).toBe(true);
    expect(exclude.test("libnss3.so(NSS_3.2)(64bit)")).toBe(true);
    expect(exclude.test("libmozsqlite3.so()(64bit)")).toBe(true);
    expect(exclude.test("libgtk-3.so.0()(64bit)")).toBe(false);
    expect(exclude.test("libnss3.so.1()(64bit)")).toBe(false);
    expect(exclude.test("libc.so.6(GLIBC_2.34)(64bit)")).toBe(false);
    expect(exclude.test("xlibxul.so()(64bit)")).toBe(false);
  });

  it("leaves the binaries as mach built them: no strip, no debuginfo, no build-id links", () => {
    expect(global("debug_package")).toBe("%{nil}");
    expect(global("__os_install_post")).toBe("%{nil}");
    expect(global("_build_id_links")).toBe("none");
  });

  it("installs the staged root and owns exactly its files, as root", () => {
    expect(spec).toContain("%install\ncp -a /tmp/vimma-package-x/rpm/. %{buildroot}/\n");
    const files = spec
      .slice(spec.indexOf("%files\n") + 7)
      .trim()
      .split("\n");
    expect(files[0]).toBe("%defattr(-,root,root,-)");
    expect(files).toEqual(
      expect.arrayContaining([
        "/usr/lib/vimma",
        "/usr/bin/vimma",
        "/usr/bin/vimma-open",
        "/usr/bin/vimma-ctl",
        "/usr/share/applications/vimma-vimma.desktop",
        "/usr/share/icons/hicolor/scalable/apps/vimma.svg",
        "/usr/share/doc/vimma",
        ...ICON_SIZES.map((s) => `/usr/share/icons/hicolor/${s}x${s}/apps/vimma.png`),
      ]),
    );
    expect(files).toHaveLength(8 + ICON_SIZES.length);
  });

  it("runs no scriptlets: rpm's file triggers refresh the desktop and icon caches", () => {
    expect(spec).not.toMatch(/^%(pre|post|preun|postun|pretrans|posttrans)\b/m);
  });

  it("refuses a maintainer without an email", () => {
    expect(() => rpmSpec({ version: "0.1.0", maintainer: "Nobody", stage: "/s", bundled })).toThrow(
      /maintainer/i,
    );
  });

  it.each([["/tmp/a b"], ["/tmp/%{x}"], ["/tmp/a;b"], ["relative/dir"]])(
    "refuses the stage path %j, which the shell or the macro expander would change",
    (stage) => {
      expect(() => rpmSpec({ version: "0.1.0", maintainer: MAINTAINER, stage, bundled })).toThrow(
        /stage/,
      );
    },
  );

  it("refuses a maintainer with a %, which rpm would expand as a macro", () => {
    expect(() =>
      rpmSpec({ version: "0.1.0", maintainer: "x %(id) <a@b.c>", stage: "/s", bundled }),
    ).toThrow(/maintainer/);
  });

  it("refuses a bundled library name it could not quote", () => {
    expect(() =>
      rpmSpec({ version: "0.1.0", maintainer: MAINTAINER, stage: "/s", bundled: ["lib(x).so"] }),
    ).toThrow(/library/);
  });
});

describe("PKGBUILD and .SRCINFO", () => {
  const desktop = desktopEntry({ wmClass: "vimma-vimma", launcher: "/opt/vimma/vimma-open" });
  const launcher = readFileSync(LAUNCHER, "utf8");
  const input = {
    version: "0.1.0",
    maintainer: MAINTAINER,
    repo: REPO,
    tarballSha256: "a".repeat(64),
    desktop,
    desktopId: "vimma-vimma",
    launcher,
    installSource: "pkgbuild-release" as InstallSource,
  };
  const build = pkgbuild(input);
  const info = srcinfo(input);

  /**
   * What a quoted here-document in the PKGBUILD writes to `target`.
   * @param text the PKGBUILD
   */
  const heredoc = (text: string, target: string) => {
    const open = `cat > "${target}" <<'`;
    const at = text.indexOf(open);
    if (at < 0) throw new Error(`no here-document writes ${target}`);
    const eol = text.indexOf("\n", at);
    const delimiter = text.slice(at + open.length, eol - 1);
    const end = text.indexOf(`\n${delimiter}\n`, eol);
    return text.slice(eol + 1, end + 1);
  };

  it("points at the release tarball with its SHA-256 filled in", () => {
    expect(build).toMatch(/^# Maintainer: Test Maintainer <test@example\.invalid>$/m);
    expect(build).toMatch(/^pkgname=vimma-bin$/m);
    expect(build).toMatch(/^pkgver=0\.1\.0$/m);
    expect(build).toMatch(/^pkgrel=1$/m);
    expect(build).toMatch(/^license=\('MPL-2\.0'\)$/m);
    expect(build).toContain(
      "https://github.com/vimma-browser/vimma/releases/download/v${pkgver}/vimma-${pkgver}-linux-x86_64.tar.xz",
    );
    expect(build).toContain(`sha256sums=('${"a".repeat(64)}')`);
  });

  it("needs nothing but itself: the tarball is its only source", () => {
    const source = /^source=\(([^)]*)\)$/m.exec(build)?.[1] ?? "";
    expect(source.trim().split(/\s+/)).toHaveLength(1);
    expect(source).toMatch(/^"vimma-\$\{pkgver\}-linux-x86_64\.tar\.xz::https:\/\//);
    expect(info.match(/^\tsource = /gm)).toHaveLength(1);
    expect(info.match(/^\tsha256sums = /gm)).toHaveLength(1);
  });

  it("says in its header how to install it from the release", () => {
    expect(PKGBUILD_INSTALL_COMMAND).toBe(
      "mkdir -p ~/.cache/vimma-build && cd ~/.cache/vimma-build && curl -fLO https://github.com/vimma-browser/vimma/releases/latest/download/PKGBUILD && makepkg -si",
    );
    expect(build).toContain(`\n#   ${PKGBUILD_INSTALL_COMMAND}\n`);
  });

  // docs/specs/m6a-updater.md decision 24: the updater's hint is this command, from one source.
  it("is the command Vimma's update check shows a pkgbuild-release install", () => {
    expect(CORE_PKGBUILD_INSTALL_COMMAND).toBe(PKGBUILD_INSTALL_COMMAND);
    const offer = {
      appVersion: "158.0.1",
      buildId: "20261028031500",
      displayVersion: "0.3.1",
      detailsUrl: "https://github.com/vimma-browser/vimma/releases/tag/v0.3.1",
      urgent: false,
      advisories: [],
      assets: {},
    };
    const where = { installDir: "/opt/vimma", appImage: null };
    expect(updateSteps("pkgbuild-release", offer, where).commands).toEqual([
      PKGBUILD_INSTALL_COMMAND,
    ]);
  });

  it("is valid bash", () => {
    expect(spawnSync("bash", ["-n"], { input: build }).status).toBe(0);
  });

  it("writes the desktop file inline, byte for byte, under the remoting name", () => {
    expect(heredoc(build, "$pkgdir/usr/share/applications/vimma-vimma.desktop")).toBe(desktop);
  });

  // #855: the entry's Exec is the launcher the PKGBUILD installs, by its absolute path.
  it("names the launcher it installs by its absolute path in the desktop file's Exec", () => {
    const exec = /^Exec=(.*) %u$/m.exec(input.desktop)?.[1];
    expect(exec).toBe("/opt/vimma/vimma-open");
    expect(build).toContain(`cat > "$pkgdir${exec}" <<'VIMMA_OPEN_EOF'`);
  });

  it("writes vimma-open inline, byte for byte, next to vimma and on PATH", () => {
    expect(heredoc(build, "$pkgdir/opt/vimma/vimma-open")).toBe(launcher);
    expect(build).toContain('chmod 755 "$pkgdir/opt/vimma/vimma-open"');
    expect(build).toContain('ln -s /opt/vimma/vimma-open "$pkgdir/usr/bin/vimma-open"');
  });

  // Spec ship-vimma-ctl, behaviour 1: the release tarball carries vimma-ctl next to vimma.
  it("puts the tarball's vimma-ctl on PATH", () => {
    expect(build).toContain('ln -s /opt/vimma/vimma-ctl "$pkgdir/usr/bin/vimma-ctl"');
  });

  it("marks the install source in is-packaged-app, per variant", () => {
    expect(build).toContain(
      `printf '%s\\n' 'vimma-package=pkgbuild-release' > "$pkgdir/opt/vimma/is-packaged-app"`,
    );
    const aur = pkgbuild({ ...input, installSource: "aur" });
    expect(aur).toContain(
      `printf '%s\\n' 'vimma-package=aur' > "$pkgdir/opt/vimma/is-packaged-app"`,
    );
    expect(aur.replace("=aur'", "=pkgbuild-release'")).toBe(build);
    expect(() => pkgbuild({ ...input, installSource: "deb" as unknown as "aur" })).toThrow(
      /install source/,
    );
  });

  // Spec package-repositories, decision 10: release.yml builds the binary vimma-bin of the pacman
  // repository from this variant, whose marker gives the update check the install type pacman.
  it("the pacman variant marks vimma-package=pacman and differs only there", () => {
    const pacman = pkgbuild({ ...input, installSource: "pacman" });
    expect(pacman).toContain(
      `printf '%s\\n' 'vimma-package=pacman' > "$pkgdir/opt/vimma/is-packaged-app"`,
    );
    expect(pacman.replace("=pacman'", "=pkgbuild-release'")).toBe(build);
  });

  it("refuses inline content that would end its here-document early", () => {
    expect(() => pkgbuild({ ...input, launcher: `${launcher}VIMMA_OPEN_EOF\n` })).toThrow(
      /VIMMA_OPEN_EOF/,
    );
    expect(() => pkgbuild({ ...input, desktop: `${desktop}VIMMA_DESKTOP_EOF\n` })).toThrow(
      /VIMMA_DESKTOP_EOF/,
    );
    expect(() => pkgbuild({ ...input, launcher: "no final newline" })).toThrow(/newline/);
  });

  // Both are interpolated into double-quoted shell words that makepkg runs, as root at install.
  it.each(['x/y")$(touch /tmp/pwn)("', "x/$(id)", 'x/"y', "x/y\nz", "x", "x/y/z"])(
    "refuses repo %j",
    (repo) => {
      expect(() => pkgbuild({ ...input, repo })).toThrow(/repo/);
      expect(() => srcinfo({ ...input, repo })).toThrow(/repo/);
    },
  );

  it.each(["$(touch /tmp/pwn)", "vimma`id`", 'vimma"', "vimma\nx", "a/b", ""])(
    "refuses desktop id %j",
    (desktopId) => {
      expect(() => pkgbuild({ ...input, desktopId })).toThrow(/desktop id/);
    },
  );

  it("accepts the repository and desktop id it is built with", () => {
    expect(() => pkgbuild({ ...input, repo: "some-org/vimma.fork_2" })).not.toThrow();
  });

  it("refuses a pre-release: the AUR gets releases only", () => {
    expect(() => pkgbuild({ ...input, version: "0.2.0-rc.1" })).toThrow(/pre-release/);
    expect(() => srcinfo({ ...input, version: "0.2.0-rc.1" })).toThrow(/pre-release/);
  });

  it("has .SRCINFO fields matching the PKGBUILD", () => {
    expect(info).toMatch(/^pkgbase = vimma-bin$/m);
    expect(info).toMatch(/^\tpkgver = 0\.1\.0$/m);
    expect(info).toMatch(/^\tpkgrel = 1$/m);
    expect(info).toMatch(/^\tlicense = MPL-2\.0$/m);
    expect(info).toContain(
      "\tsource = vimma-0.1.0-linux-x86_64.tar.xz::https://github.com/vimma-browser/vimma/releases/download/v0.1.0/vimma-0.1.0-linux-x86_64.tar.xz\n",
    );
    expect(info).toContain(`\tsha256sums = ${"a".repeat(64)}\n`);
    expect(info).toMatch(/\npkgname = vimma-bin\n$/);
  });

  it.skipIf(!has("makepkg"))("equals makepkg --printsrcinfo", () => {
    const dir = tempDir("vimma-pkgbuild-");
    writeFileSync(join(dir, "PKGBUILD"), build);
    const printed = execFileSync("makepkg", ["--printsrcinfo"], { cwd: dir, encoding: "utf8" });
    expect(info).toBe(printed);
  });
});

describe("SHA256SUMS", () => {
  it("lists each file by name, sorted, in sha256sum format", () => {
    const dir = tempDir("vimma-sums-");
    writeFileSync(join(dir, "b.bin"), "bee");
    writeFileSync(join(dir, "a.bin"), "ay");
    const text = sha256sums([join(dir, "b.bin"), join(dir, "a.bin")]);
    expect(text).toBe(`${sha256("ay")}  a.bin\n${sha256("bee")}  b.bin\n`);
  });
});

describe("packageRelease on a fake ./mach package tarball", () => {
  let result: ReturnType<typeof packageRelease>;
  let tarball: string;
  let tool: { tool: string; log: string };
  let out: string;
  let ctl: string;
  let ctlLicenses: string;
  const deb = has("dpkg-deb");
  const rpm = has("rpmbuild");

  beforeAll(() => {
    // tempDir() is per test; these outlive one, so they go when the describe ends.
    const dirs = ["vimma-tarball-", "vimma-tool-", "vimma-out-", "vimma-rt-", "vimma-work-"].map(
      (prefix) => mkdtempSync(join(tmpdir(), prefix)),
    );
    const [tarDir, toolDir, outDir, rtDir, work] = dirs as [string, string, string, string, string];
    tarball = fakeMachTarball({}, tarDir);
    ({ ctl, ctlLicenses } = fakeCtl(toolDir));
    tool = fakeAppimagetool(toolDir);
    out = outDir;
    const runtime = join(rtDir, "runtime-x86_64");
    writeFileSync(runtime, "runtime");
    result = packageRelease({
      workDir: work,
      tarball,
      outDir: out,
      config: surfer("0.1.0"),
      tag: "v0.1.0",
      maintainer: MAINTAINER,
      repo: REPO,
      brandDir: BRAND_DIR,
      appimagetool: tool.tool,
      runtime,
      ctl,
      ctlLicenses,
      buildDeb: deb,
      buildRpm: rpm,
    });
    return () => {
      for (const d of dirs) rmSync(d, { recursive: true, force: true });
    };
  });

  // Spec ship-vimma-ctl, behaviour 1: the release tarball is mach's with vimma-ctl added next
  // to vimma, so an update that unpacks it replaces both together.
  it("repacks the mach tarball under the release name with vimma-ctl next to vimma", () => {
    const listing = (file: string) =>
      execFileSync("tar", ["-tJf", file], { encoding: "utf8" })
        .trim()
        .split("\n")
        .filter((p) => !p.endsWith("/"))
        .sort();
    const release = join(out, "vimma-0.1.0-linux-x86_64.tar.xz");
    const notices = CTL_LICENSE_FILES.map((f) => `vimma/vimma-ctl-licenses/${f}`);
    expect(listing(release)).toEqual([...listing(tarball), "vimma/vimma-ctl", ...notices].sort());
    const mach = tempDir("vimma-mach-x-");
    const ours = tempDir("vimma-release-x-");
    execFileSync("tar", ["-xJf", tarball, "-C", mach]);
    execFileSync("tar", ["-xJf", release, "-C", ours]);
    for (const path of listing(tarball)) {
      expectSameBytes(join(ours, path), join(mach, path));
      expect(mode(join(ours, path)), path).toBe(mode(join(mach, path)));
    }
    expectSameBytes(join(ours, "vimma/vimma-ctl"), ctl);
    expect(mode(join(ours, "vimma/vimma-ctl"))).toBe(0o755);
    for (const file of CTL_LICENSE_FILES) {
      const path = join(ours, "vimma/vimma-ctl-licenses", file);
      expectSameBytes(path, join(ctlLicenses, file));
      expect(mode(path), file).toBe(0o644);
    }
    expect(mode(join(ours, "vimma/vimma-ctl-licenses/licenses"))).toBe(0o755);
    // GNU tar lists `0/0`, bsdtar (macOS) `0 0`: owner and group 0 either way.
    const owners = execFileSync("tar", ["--numeric-owner", "-tvJf", release], { encoding: "utf8" });
    for (const line of owners.trim().split("\n"))
      expect(line).toMatch(/^\S+\s+(?:\d+\s+)?0[/ ]\s*0\s/);
  });

  it("puts vimma-ctl next to vimma in the AppDir, and on PATH in the .deb and the .rpm", () => {
    const lib = (root: string) => join(root, "usr/lib/vimma/vimma-ctl");
    for (const root of [result.appDir, result.debRoot, result.rpmRoot]) {
      expectSameBytes(lib(root), ctl);
      expect(mode(lib(root))).toBe(0o755);
    }
    for (const root of [result.debRoot, result.rpmRoot]) {
      expect(readlinkSync(join(root, "usr/bin/vimma-ctl"))).toBe("../lib/vimma/vimma-ctl");
    }
  });

  // #516: the libraries the static vimma-ctl links come with their notices, next to it.
  it("puts vimma-ctl's notices next to it in the AppDir, the .deb and the .rpm", () => {
    for (const root of [result.appDir, result.debRoot, result.rpmRoot]) {
      for (const file of CTL_LICENSE_FILES) {
        expectSameBytes(
          join(root, "usr/lib/vimma/vimma-ctl-licenses", file),
          join(ctlLicenses, file),
        );
      }
    }
    for (const root of [result.debRoot, result.rpmRoot]) {
      expect(readFileSync(join(root, "usr/share/doc/vimma/copyright"), "utf8")).toContain(
        "/usr/lib/vimma/vimma-ctl-licenses/",
      );
    }
    expect(thirdPartyNotes()).toContain("vimma-ctl-licenses/");
  });

  it("lays out the AppDir with AppRun, desktop file, icon and the app", () => {
    const app = result.appDir;
    expect(mode(join(app, "AppRun"))).toBe(0o755);
    expect(readFileSync(join(app, "AppRun"), "utf8")).toBe(appRun());
    expect(existsSync(join(app, "vimma.desktop"))).toBe(false);
    expect(readFileSync(join(app, "vimma-vimma.desktop"), "utf8")).toMatch(
      /^StartupWMClass=vimma-vimma$/m,
    );
    expectSameBytes(join(app, "vimma.png"), join(BRAND_DIR, "logo256.png"));
    expect(mode(join(app, "usr/lib/vimma/vimma"))).toBe(0o755);
    expect(mode(join(app, "usr/lib/vimma/vimma-open"))).toBe(0o755);
    expectSameBytes(join(app, "usr/lib/vimma/vimma-open"), LAUNCHER);
    expect(mode(join(app, "usr/lib/vimma/libxul.so"))).toBe(0o755);
    expect(mode(join(app, "usr/lib/vimma/omni.ja"))).toBe(0o644);
    expect(existsSync(join(app, "usr/share/applications/vimma-vimma.desktop"))).toBe(true);
    for (const size of ICON_SIZES) {
      const icon = join(app, `usr/share/icons/hicolor/${size}x${size}/apps/vimma.png`);
      expectSameBytes(icon, join(BRAND_DIR, `logo${size}.png`));
      expect(mode(icon)).toBe(0o644);
    }
    expect(existsSync(join(app, "usr/share/icons/hicolor/scalable/apps/vimma.svg"))).toBe(true);
  });

  it("ships the LGPL-2.1 text and a notice for the statically linked runtime", () => {
    const doc = join(result.appDir, "usr/share/doc/vimma");
    const lgpl = readFileSync(join(doc, "LGPL-2.1.txt"), "utf8");
    expect(lgpl).toMatch(/GNU LESSER GENERAL PUBLIC LICENSE\s+Version 2\.1, February 1999/);
    expect(mode(join(doc, "LGPL-2.1.txt"))).toBe(0o644);
    const notice = readFileSync(join(doc, "APPIMAGE-RUNTIME-NOTICE.txt"), "utf8");
    expect(notice).toContain(`type2-runtime ${RUNTIME_RELEASE}`);
    expect(notice).toContain(`https://github.com/AppImage/type2-runtime/tree/${RUNTIME_RELEASE}`);
    expect(notice).toMatch(/libfuse 3\.15\.0/);
    expect(notice).toMatch(/LGPL-2\.1/);
    expect(notice).toMatch(/--appimage-extract/);
    expect(notice).toMatch(/replace/i);
  });

  it("writes third-party release notes naming the runtime and its source", () => {
    const notes = readFileSync(join(out, "notes/third-party.md"), "utf8");
    expect(notes).toBe(thirdPartyNotes());
    expect(notes).toContain(RUNTIME_RELEASE);
    expect(notes).toMatch(/LGPL-2\.1/);
  });

  // 0.1.6 on a Mac shows the Linux tarball command; the release notes are what it links to.
  it("writes update steps for the release notes: Homebrew, the release's .dmg, the guide", () => {
    const notes = readFileSync(join(out, "notes/updating.md"), "utf8");
    expect(notes).toBe(updatingNotes("0.1.0", REPO));
    expect(notes.split("\n")[0]).toBe("### Updating");
    expect(notes).toContain("`brew upgrade --cask vimma`");
    expect(notes).toContain("`vimma-0.1.0-macos-aarch64.dmg`");
    expect(notes).toContain(`https://github.com/${REPO}/blob/main/docs/guide.md#updates`);
    expect(readFileSync(defined(DOCS["docs/guide.md"]), "utf8")).toMatch(/^## Updates$/m);
  });

  it("runs appimagetool with the pinned runtime, no AppStream and ARCH=x86_64", () => {
    const args = readFileSync(tool.log, "utf8").trim().split("\n");
    expect(args[0]).toBe("ARCH=x86_64");
    expect(args).toContain("--no-appstream");
    expect(args[args.indexOf("--runtime-file") + 1]).toMatch(/runtime-x86_64$/);
    expect(args.at(-2)).toBe(result.appDir);
    expect(args.at(-1)).toBe(join(out, "vimma-0.1.0-x86_64.AppImage"));
  });

  it("stages the .deb with control, maintainer scripts, symlink, desktop file and icons", () => {
    const root = result.debRoot;
    expect(mode(join(root, "DEBIAN"))).toBe(0o755);
    expect(mode(join(root, "DEBIAN/control"))).toBe(0o644);
    expect(readFileSync(join(root, "DEBIAN/control"), "utf8")).toMatch(/^Version: 0\.1\.0$/m);
    for (const script of ["postinst", "prerm"]) {
      const path = join(root, "DEBIAN", script);
      expect(mode(path)).toBe(0o755);
      expect(spawnSync("sh", ["-n", path]).status).toBe(0);
      expect(readFileSync(path, "utf8")).toMatch(/update-alternatives/);
    }
    expect(lstatSync(join(root, "usr/bin/vimma")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(root, "usr/bin/vimma"))).toBe("../lib/vimma/vimma");
    expect(mode(join(root, "usr/lib/vimma/vimma"))).toBe(0o755);
    expect(readlinkSync(join(root, "usr/bin/vimma-open"))).toBe("../lib/vimma/vimma-open");
    expect(mode(join(root, "usr/lib/vimma/vimma-open"))).toBe(0o755);
    expect(existsSync(join(root, "usr/share/applications/vimma-vimma.desktop"))).toBe(true);
    expect(existsSync(join(root, "usr/share/icons/hicolor/512x512/apps/vimma.png"))).toBe(true);
    expect(readFileSync(join(root, "usr/share/doc/vimma/copyright"), "utf8")).toMatch(/MPL-2\.0/);
    const installed = Number(
      /^Installed-Size: (\d+)$/m.exec(readFileSync(join(root, "DEBIAN/control"), "utf8"))?.[1],
    );
    expect(installed).toBeGreaterThan(0);
  });

  it.skipIf(!deb)("builds a .deb that dpkg-deb can read", () => {
    const file = join(out, "vimma_0.1.0_amd64.deb");
    const info = execFileSync("dpkg-deb", ["--field", file, "Package", "Version"], {
      encoding: "utf8",
    });
    expect(info).toBe("Package: vimma\nVersion: 0.1.0\n");
    const contents = execFileSync("dpkg-deb", ["--contents", file], { encoding: "utf8" });
    expect(contents).toMatch(/root\/root .* \.\/usr\/lib\/vimma\/vimma\n/);
    expect(contents).toMatch(/\.\/usr\/bin\/vimma -> \.\.\/lib\/vimma\/vimma/);
    expect(contents).toMatch(/^-rwxr-xr-x root\/root .* \.\/usr\/lib\/vimma\/vimma-ctl$/m);
    expect(contents).toMatch(/\.\/usr\/bin\/vimma-ctl -> \.\.\/lib\/vimma\/vimma-ctl/);
    expect(contents).toMatch(
      /^-rw-r--r-- root\/root .* \.\/usr\/lib\/vimma\/vimma-ctl-licenses\/musl-COPYRIGHT$/m,
    );
  });

  it("stages the .rpm root as the .deb's, without dpkg's control files", () => {
    const root = result.rpmRoot;
    expect(existsSync(join(root, "DEBIAN"))).toBe(false);
    expect(readlinkSync(join(root, "usr/bin/vimma"))).toBe("../lib/vimma/vimma");
    expect(readlinkSync(join(root, "usr/bin/vimma-open"))).toBe("../lib/vimma/vimma-open");
    expect(mode(join(root, "usr/lib/vimma/vimma"))).toBe(0o755);
    expect(mode(join(root, "usr/lib/vimma/libxul.so"))).toBe(0o755);
    expectSameBytes(join(root, "usr/lib/vimma/vimma-open"), LAUNCHER);
    expect(mode(join(root, "usr/lib/vimma/vimma-open"))).toBe(0o755);
    expect(readFileSync(join(root, "usr/share/applications/vimma-vimma.desktop"), "utf8")).toBe(
      readFileSync(join(result.debRoot, "usr/share/applications/vimma-vimma.desktop"), "utf8"),
    );
    for (const size of ICON_SIZES) {
      const icon = `usr/share/icons/hicolor/${size}x${size}/apps/vimma.png`;
      expectSameBytes(join(root, icon), join(BRAND_DIR, `logo${size}.png`));
    }
    expect(existsSync(join(root, "usr/share/icons/hicolor/scalable/apps/vimma.svg"))).toBe(true);
    expect(readFileSync(join(root, "usr/share/doc/vimma/copyright"), "utf8")).toMatch(/MPL-2\.0/);
  });

  it.skipIf(!rpm)("builds an .rpm that rpm can read, owned by root", () => {
    const file = join(out, "vimma-0.1.0-1.x86_64.rpm");
    const q = (args: string[]) => execFileSync("rpm", ["-qp", ...args, file], { encoding: "utf8" });
    expect(q(["--qf", "%{NAME} %{VERSION} %{RELEASE} %{ARCH} %{LICENSE}\n"])).toBe(
      "vimma 0.1.0 1 x86_64 MPL-2.0\n",
    );
    const list = q(["-lv"]);
    expect(list).toMatch(/^-rwxr-xr-x +1 root +root .* \/usr\/lib\/vimma\/vimma$/m);
    expect(list).toMatch(/^-rw-r--r-- +1 root +root .* \/usr\/lib\/vimma\/is-packaged-app$/m);
    expect(list).toMatch(/ \/usr\/bin\/vimma -> \.\.\/lib\/vimma\/vimma$/m);
    expect(list).toMatch(/^-rwxr-xr-x +1 root +root .* \/usr\/lib\/vimma\/vimma-ctl$/m);
    expect(list).toMatch(/ \/usr\/bin\/vimma-ctl -> \.\.\/lib\/vimma\/vimma-ctl$/m);
    expect(list).toMatch(
      /^-rw-r--r-- +1 root +root .* \/usr\/lib\/vimma\/vimma-ctl-licenses\/musl-COPYRIGHT$/m,
    );
    expect(q(["--requires"])).toMatch(/^hicolor-icon-theme$/m);
    expect(q(["--provides"])).not.toMatch(/libxul/);
    const x = tempDir("vimma-rpm-x-");
    execFileSync("sh", ["-c", `rpm2cpio "${file}" | cpio -idm --quiet`], { cwd: x });
    expect(readFileSync(join(x, "usr/lib/vimma/is-packaged-app"), "utf8")).toBe(
      "vimma-package=rpm\n",
    );
  });

  // docs/specs/m6a-updater.md §3: Firefox only tests that the file exists; the line tells Vimma's
  // update check which hint to show. A .deb without it was told to untar over /usr/lib.
  it("every package type except the tarball carries the marker", () => {
    const marker = (root: string) => join(root, "usr/lib/vimma/is-packaged-app");
    expect(readFileSync(marker(result.appDir), "utf8")).toBe("vimma-package=appimage\n");
    expect(mode(marker(result.appDir))).toBe(0o644);
    expect(readFileSync(marker(result.debRoot), "utf8")).toBe("vimma-package=deb\n");
    expect(mode(marker(result.debRoot))).toBe(0o644);
    expect(readFileSync(marker(result.rpmRoot), "utf8")).toBe("vimma-package=rpm\n");
    expect(mode(marker(result.rpmRoot))).toBe(0o644);
    expect(readFileSync(join(out, "PKGBUILD"), "utf8")).toContain(
      `printf '%s\\n' 'vimma-package=pkgbuild-release' > "$pkgdir/opt/vimma/is-packaged-app"`,
    );
    const listing = execFileSync("tar", ["-tJf", join(out, "vimma-0.1.0-linux-x86_64.tar.xz")], {
      encoding: "utf8",
    });
    expect(listing).toContain("vimma/omni.ja");
    expect(listing).not.toContain("is-packaged-app");
  });

  it.skipIf(!deb)("puts the marker into the built .deb", () => {
    const file = join(out, "vimma_0.1.0_amd64.deb");
    const contents = execFileSync("dpkg-deb", ["--contents", file], { encoding: "utf8" });
    expect(contents).toMatch(/^-rw-r--r-- root\/root .* \.\/usr\/lib\/vimma\/is-packaged-app$/m);
    const x = tempDir("vimma-deb-x-");
    execFileSync("dpkg-deb", ["-x", file, x]);
    expect(readFileSync(join(x, "usr/lib/vimma/is-packaged-app"), "utf8")).toBe(
      "vimma-package=deb\n",
    );
  });

  it("gives each package type its own update hint, and only the tarball an untar", () => {
    const offer = {
      appVersion: "158.0.1",
      buildId: "20261028031500",
      displayVersion: "0.3.1",
      detailsUrl: "https://github.com/vimma-browser/vimma/releases/tag/v0.3.1",
      urgent: false,
      advisories: [],
      assets: {},
    };
    const read = (root: string) =>
      readFileSync(join(root, "usr/lib/vimma/is-packaged-app"), "utf8");
    const deb = installTypeFrom({ packaged: true, marker: read(result.debRoot) });
    expect(deb).toBe("deb");
    const debSteps = updateSteps(deb, offer, { installDir: "/usr/lib/vimma", appImage: null });
    expect(debSteps.commands.join("\n")).toMatch(/sudo apt install \.\/vimma_0\.3\.1_amd64\.deb$/);
    const rpmType = installTypeFrom({ packaged: true, marker: read(result.rpmRoot) });
    expect(rpmType).toBe("rpm");
    const rpmSteps = updateSteps(rpmType, offer, { installDir: "/usr/lib/vimma", appImage: null });
    expect(rpmSteps.commands.join("\n")).toMatch(
      /sudo dnf install \.\/vimma-0\.3\.1-1\.x86_64\.rpm$/m,
    );
    const appImage = "/home/u/Apps/vimma-0.1.0-x86_64.AppImage";
    const app = installTypeFrom({ packaged: true, marker: read(result.appDir) });
    expect(app).toBe("appimage");
    const appSteps = updateSteps(app, offer, {
      installDir: "/tmp/.mount_x/usr/lib/vimma",
      appImage,
    });
    expect(appSteps.commands.join("\n")).toContain("vimma-0.3.1-x86_64.AppImage");
    for (const steps of [debSteps, rpmSteps, appSteps]) {
      expect(steps.commands.join("\n")).not.toMatch(/\btar\b/);
    }
    expect(installTypeFrom({ packaged: true, marker: null })).toBe("tarball");
  });

  it("install-type.ts names each staged package as the update check would", () => {
    const script = fileURLToPath(new URL("../install-type.ts", import.meta.url));
    const type = (dir: string, env: Record<string, string> = {}) => {
      // Not inherited: a test run from inside an AppImage would otherwise set it.
      const base = { ...process.env };
      delete base.APPIMAGE;
      return execFileSync(process.execPath, [script, dir], {
        encoding: "utf8",
        env: { ...base, ...env },
      });
    };
    expect(type(join(result.debRoot, "usr/lib/vimma"))).toBe("deb\n");
    expect(type(join(result.rpmRoot, "usr/lib/vimma"))).toBe("rpm\n");
    const appImage = { APPIMAGE: "/home/u/vimma-0.1.0-x86_64.AppImage" };
    expect(type(join(result.appDir, "usr/lib/vimma"), appImage)).toBe("appimage\n");
    expect(type(join(result.appDir, "usr/lib/vimma"))).toBe("appimage\n");
    const unpacked = tempDir("vimma-unpacked-");
    execFileSync("tar", ["-xJf", join(out, "vimma-0.1.0-linux-x86_64.tar.xz"), "-C", unpacked]);
    expect(type(join(unpacked, "vimma"))).toBe("tarball\n");
    // #1188: a tarball started from another AppImage's process inherits its $APPIMAGE.
    expect(type(join(unpacked, "vimma"), appImage)).toBe("tarball\n");
    expect(spawnSync(process.execPath, [script]).status).toBe(64);
  });

  // #855: Firefox's shell service matches its own entry only by the Exec program's exact path.
  it("names each package's installed vimma-open by its absolute path in the desktop entry", () => {
    const exec = (text: string) => /^Exec=(\/\S+) %u$/m.exec(text)?.[1];
    for (const root of [result.debRoot, result.rpmRoot]) {
      const entry = readFileSync(join(root, "usr/share/applications/vimma-vimma.desktop"), "utf8");
      expect(exec(entry)).toBe("/usr/lib/vimma/vimma-open");
      expectSameBytes(join(root, "usr/lib/vimma/vimma-open"), LAUNCHER);
    }
    const build = readFileSync(join(out, "PKGBUILD"), "utf8");
    const entry = /<<'VIMMA_DESKTOP_EOF'\n([\s\S]*?)VIMMA_DESKTOP_EOF\n/.exec(build)?.[1] ?? "";
    expect(exec(entry)).toBe("/opt/vimma/vimma-open");
    expect(build).toContain(`cat > "$pkgdir/opt/vimma/vimma-open" <<'VIMMA_OPEN_EOF'`);
    // The AppImage's entry is rewritten by whatever integrates it, to the .AppImage's path;
    // AppRun sets MOZ_APP_LAUNCHER to that path.
    expect(readFileSync(join(result.appDir, "vimma-vimma.desktop"), "utf8")).toMatch(
      /^Exec=vimma-open %u$/m,
    );
  });

  it("writes the release PKGBUILD and SRCINFO with the release tarball's SHA-256", () => {
    const tarSum = sha256(readFileSync(join(out, "vimma-0.1.0-linux-x86_64.tar.xz")));
    const build = readFileSync(join(out, "PKGBUILD"), "utf8");
    expect(build).toContain(`sha256sums=('${tarSum}')`);
    expect(build).toContain("'vimma-package=pkgbuild-release'");
    expect(build).toMatch(/^# Maintainer: Test Maintainer/m);
    expect(readFileSync(join(out, "SRCINFO"), "utf8")).toContain(`\tsha256sums = ${tarSum}\n`);
  });

  it("writes the AUR variant, which differs only in its install source", () => {
    const aur = result.aurDir;
    expect(readdirSync(aur).sort()).toEqual([".SRCINFO", "PKGBUILD"]);
    const build = readFileSync(join(aur, "PKGBUILD"), "utf8");
    expect(build).toContain("'vimma-package=aur'");
    expect(build.replace("=aur'", "=pkgbuild-release'")).toBe(
      readFileSync(join(out, "PKGBUILD"), "utf8"),
    );
    expect(readFileSync(join(aur, ".SRCINFO"), "utf8")).toBe(
      readFileSync(join(out, "SRCINFO"), "utf8"),
    );
  });

  // Not a release asset: release.yml's package job builds the pacman repository's package from it.
  it("writes the pacman variant, which differs only in its install source", () => {
    expect(readdirSync(join(out, "pacman"))).toEqual(["PKGBUILD"]);
    const build = readFileSync(join(out, "pacman/PKGBUILD"), "utf8");
    expect(build).toContain("'vimma-package=pacman'");
    expect(build.replace("=pacman'", "=pkgbuild-release'")).toBe(
      readFileSync(join(out, "PKGBUILD"), "utf8"),
    );
    expect(readFileSync(join(out, "SHA256SUMS"), "utf8")).not.toContain("pacman");
  });

  it("writes SHA256SUMS that sha256sum -c accepts, for every release file", () => {
    const sums = readFileSync(join(out, "SHA256SUMS"), "utf8");
    const names = sums
      .trim()
      .split("\n")
      .map((line) => line.split("  ")[1]);
    const expected = [
      "PKGBUILD",
      "SRCINFO",
      "vimma-0.1.0-linux-x86_64.tar.xz",
      "vimma-0.1.0-x86_64.AppImage",
    ];
    if (deb) expected.push("vimma_0.1.0_amd64.deb");
    if (rpm) expected.push("vimma-0.1.0-1.x86_64.rpm");
    expect(names).toEqual(expected.sort());
    expect(spawnSync("sha256sum", ["-c", "SHA256SUMS"], { cwd: out }).status).toBe(0);
  });

  it("leaves only release files in the output dir", () => {
    const files = readdirSync(out).sort();
    expect(files).toContain("SHA256SUMS");
    expect(
      files.every((f) => /^(vimma|SHA256SUMS|PKGBUILD$|SRCINFO$|aur$|pacman$|notes$)/.test(f)),
    ).toBe(true);
  });
});

// Spec nix-package, decision 3: with the commit the release was built from (release.yml passes it
// only while NIX_RELEASE_ENABLED is `true`), the release gains vimma.nix, listed in SHA256SUMS.
describe("packageRelease writes the Nix package when given the release commit", () => {
  const COMMIT = "c91f413acbf2d69f6fcffbab4b327b5319dcd34d";
  const run = (extra: { nixCommit?: string; display?: string }) => {
    const out = tempDir("vimma-out-");
    packageRelease({
      tarball: fakeMachTarball(),
      outDir: out,
      config: surfer(extra.display ?? "0.1.0", "162.0"),
      maintainer: MAINTAINER,
      repo: REPO,
      brandDir: BRAND_DIR,
      ...fakeCtl(),
      buildDeb: false,
      buildRpm: false,
      nixCommit: extra.nixCommit,
    });
    return out;
  };

  it("writes vimma.nix for the release tarball and lists it in SHA256SUMS", () => {
    const out = run({ nixCommit: COMMIT });
    const nix = readFileSync(join(out, "vimma.nix"), "utf8");
    const sums = readFileSync(join(out, "SHA256SUMS"), "utf8");
    expect(sums).toContain(`${sha256(nix)}  vimma.nix\n`);
    const tarball = /^([0-9a-f]{64}) {2}vimma-0\.1\.0-linux-x86_64\.tar\.xz$/m.exec(sums)?.[1];
    expect(nix).toContain(
      `hash = "sha256-${Buffer.from(defined(tarball), "hex").toString("base64")}";`,
    );
    expect(nix).toContain(`commit = "${COMMIT}";`);
    expect(nix).toContain('firefoxVersion = "162.0";');
    expect(nix).toContain("Exec=/vimma-nix-out/lib/vimma/vimma-open %u");
    expect(spawnSync("sha256sum", ["-c", "SHA256SUMS"], { cwd: out }).status).toBe(0);
  });

  it("writes no vimma.nix without the commit", () => {
    const out = run({});
    expect(existsSync(join(out, "vimma.nix"))).toBe(false);
    expect(readFileSync(join(out, "SHA256SUMS"), "utf8")).not.toContain("vimma.nix");
  });

  it("refuses a commit that is not 40 lower-case hex digits, and a pre-release", () => {
    expect(() => run({ nixCommit: "main" })).toThrow(/commit/);
    expect(() => run({ nixCommit: COMMIT, display: "0.1.0-rc.1" })).toThrow(/version/);
  });
});

describe("packageRelease includes an SBOM given next to it", () => {
  const bom = {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    metadata: {
      component: { name: "vimma", version: "0.1.0" },
      properties: [{ name: "vimma:sbom:scope", value: "Components vendored in the tree." }],
    },
    components: [{ type: "application", "bom-ref": "firefox", name: "firefox" }],
  };
  const ctlComponent = {
    type: "application",
    "bom-ref": "ctl",
    name: "vimma-ctl",
    version: "0.1.0",
  };
  const run = (extra: { ctlComponent?: string }) => {
    const out = tempDir("vimma-out-");
    const dir = tempDir("vimma-sbom-");
    const sbom = join(dir, "vimma-0.1.0.cdx.json");
    writeFileSync(sbom, `${JSON.stringify(bom)}\n`);
    packageRelease({
      tarball: fakeMachTarball(),
      outDir: out,
      config: surfer("0.1.0"),
      maintainer: MAINTAINER,
      repo: REPO,
      brandDir: BRAND_DIR,
      sbom,
      ...fakeCtl(),
      buildDeb: false,
      buildRpm: false,
      ...extra,
    });
    return out;
  };

  // #516: the SBOM lists the vimma-ctl every package carries, as the ctl job described it.
  it("adds vimma-ctl to the SBOM and the SBOM to SHA256SUMS", () => {
    const component = join(tempDir("vimma-ctl-component-"), "vimma-ctl.cdx.json");
    writeFileSync(component, JSON.stringify(ctlComponent));
    const out = run({ ctlComponent: component });
    expect(readFileSync(join(out, "SHA256SUMS"), "utf8")).toContain("  vimma-0.1.0.cdx.json\n");
    const written = JSON.parse(readFileSync(join(out, "vimma-0.1.0.cdx.json"), "utf8"));
    expect(written.components.map((c: { name: string }) => c.name)).toEqual([
      "firefox",
      "vimma-ctl",
    ]);
  });

  it("refuses an SBOM without vimma-ctl's component", () => {
    expect(() => run({})).toThrow(/--ctl-component/);
  });
});

describe("packageRelease cleans up after itself", () => {
  /**
   * Runs `fn` with TMPDIR at a fresh dir of its own and returns what was left in it. The shared
   * temp dir of the run cannot tell the tool's scratch dir from another test file's, such as
   * update-workflow.test.ts's vimma-package-check- dirs made in parallel.
   */
  const leftBy = (fn: (root: string) => void): string[] => {
    const finish = isolateTmp(process.env, tmpdir());
    let left: string[];
    try {
      fn(process.env.TMPDIR as string);
    } finally {
      left = finish();
    }
    return left;
  };
  const opts = (tarball: string) => ({
    tarball,
    outDir: tempDir("vimma-out-"),
    config: surfer("0.1.0"),
    maintainer: MAINTAINER,
    repo: REPO,
    brandDir: BRAND_DIR,
    ...fakeCtl(),
    buildDeb: false,
    buildRpm: false,
  });

  it("removes its scratch dir when it made one", () => {
    const options = opts(fakeMachTarball());
    const left = leftBy((root) => {
      const { appDir } = packageRelease(options);
      expect(appDir.startsWith(join(root, "vimma-package-"))).toBe(true);
    });
    expect(left).toEqual([]);
  });

  // Spec ship-vimma-ctl, behaviour 1: no release goes out without the client.
  it("refuses to package without an executable vimma-ctl", () => {
    const withoutCtl = { ...opts(fakeMachTarball()), ctl: undefined };
    expect(() => packageRelease(withoutCtl)).toThrow(/vimma-ctl/);
    const missing = join(tempDir("vimma-no-ctl-"), "vimma-ctl");
    expect(() => packageRelease({ ...opts(fakeMachTarball()), ctl: missing })).toThrow(/vimma-ctl/);
    const plain = join(tempDir("vimma-plain-ctl-"), "vimma-ctl");
    writeFileSync(plain, "not executable\n");
    expect(() => packageRelease({ ...opts(fakeMachTarball()), ctl: plain })).toThrow(/vimma-ctl/);
  });

  // #516: the static vimma-ctl links musl and Rust's standard library, whose MIT terms ask for
  // their notices in every copy.
  it("refuses to package without vimma-ctl's notices", () => {
    const without = { ...opts(fakeMachTarball()), ctlLicenses: undefined };
    expect(() => packageRelease(without)).toThrow(/--ctl-licenses/);
    for (const omit of ["README.txt", "musl-COPYRIGHT", "rust-std-COPYRIGHT.html"]) {
      const partial = { ...opts(fakeMachTarball()), ...fakeCtl(undefined, { omit }) };
      expect(() => packageRelease(partial), omit).toThrow(new RegExp(omit.replace(".", "\\.")));
    }
  });

  it("removes it when packaging fails too", () => {
    const options = opts(fakeMachTarball({ name: "Firefox" }));
    const left = leftBy(() => expect(() => packageRelease(options)).toThrow());
    expect(left).toEqual([]);
  });

  it("keeps a workDir it was given", () => {
    const work = tempDir("vimma-work-");
    const result = packageRelease({ ...opts(fakeMachTarball()), workDir: work });
    expect(result.appDir).toBe(join(work, "AppDir"));
    expect(existsSync(join(result.appDir, "AppRun"))).toBe(true);
  });
});

describe("packageRelease refuses bad input", () => {
  const run = (tarball: string) => () =>
    packageRelease({
      tarball,
      outDir: tempDir("vimma-out-"),
      config: surfer("0.1.0"),
      maintainer: MAINTAINER,
      repo: REPO,
      brandDir: BRAND_DIR,
      buildDeb: false,
      buildRpm: false,
    });

  it("a tarball without vimma/vimma", () => {
    expect(run(fakeMachTarball({ omit: "vimma" }))).toThrow(/vimma\/vimma/);
  });

  it("a tarball that already carries an install-source marker", () => {
    const marked = fakeMachTarball({ extra: { "is-packaged-app": "vimma-package=deb\n" } });
    expect(run(marked)).toThrow(/is-packaged-app/);
  });

  it("a tarball of another brand", () => {
    expect(run(fakeMachTarball({ name: "Firefox" }))).toThrow(/Name=Firefox/);
  });

  it("an output dir rpm's macro expander would change, before rpmbuild runs", () => {
    const outDir = join(tempDir("vimma-out-"), "a%{x}b");
    expect(() =>
      packageRelease({
        tarball: fakeMachTarball(),
        outDir,
        config: surfer("0.1.0"),
        maintainer: MAINTAINER,
        repo: REPO,
        brandDir: BRAND_DIR,
        ...fakeCtl(),
        buildDeb: false,
        buildRpm: true,
      }),
    ).toThrow(/rpm output dir/);
  });
});

describe("RUNTIME_RELEASE", () => {
  it("is the runtime fetch-appimagetool.sh pins", () => {
    const script = readFileSync(new URL("../fetch-appimagetool.sh", import.meta.url), "utf8");
    expect(script).toContain(`RUNTIME_RELEASE=${RUNTIME_RELEASE}\n`);
  });
});

describe("cosign identity", () => {
  const re = new RegExp(IDENTITY_REGEXP);
  const wf = "https://github.com/vimma-browser/vimma/.github/workflows/release.yml@";

  // release-please.yml starts release.yml on main (workflow_dispatch), and so does a manual
  // re-run: every release since v0.1.1 is signed by release.yml at refs/heads/main, and nothing
  // else may pass, a tag ref included.
  it("accepts release.yml at refs/heads/main", () => {
    expect(re.test(`${wf}refs/heads/main`)).toBe(true);
  });

  it.each([
    [`${wf}refs/tags/v0.1.0`],
    [`${wf}refs/tags/v12.34.56`],
    ["https://github.com/vimma-browser/vimma/.github/workflows/release-please.yml@refs/heads/main"],
    ["https://github.com/vimma-browser/vimma/.github/workflows/aur.yml@refs/heads/main"],
    [`${wf}refs/heads/evil`],
    [`${wf}refs/heads/main-evil`],
    [`${wf}refs/tags/v0.1.0-rc.1`],
    [`${wf}refs/tags/v0.1.0x`],
    [`${wf}refs/pull/1/merge`],
    ["https://github.com/vimma-browser/vimma/.github/workflows/nightly.yml@refs/heads/main"],
    ["https://github.com/evil/vimma/.github/workflows/release.yml@refs/heads/main"],
    [`x${wf}refs/heads/main`],
  ])("refuses %s", (identity) => {
    expect(re.test(identity)).toBe(false);
  });

  it.each([
    "docs/runbook/ci-release-packages.md",
    "docs/guide.md",
    ".github/workflows/aur.yml",
    ".github/workflows/homebrew.yml",
  ])("is the regexp %s tells users to verify with", (path) => {
    const text = readFileSync(defined(DOCS[path], path), "utf8");
    expect(text).toContain(`--certificate-identity-regexp '${IDENTITY_REGEXP}'`);
    expect(text).toContain("--certificate-oidc-issuer https://token.actions.githubusercontent.com");
  });
});

describe("the documented Arch Linux command", () => {
  /** @param path relative to the repository root */
  const doc = (path: string) => readFileSync(defined(DOCS[path], path), "utf8");

  it.each([
    "README.md",
    "docs/guide.md",
    "docs/specs/m6a-updater.md",
    "docs/specs/m6-packaging.md",
  ])("%s gives the command the PKGBUILD's header gives", (path) => {
    expect(doc(path).replace(/\n\s*/g, " ")).toContain(PKGBUILD_INSTALL_COMMAND);
  });
});
