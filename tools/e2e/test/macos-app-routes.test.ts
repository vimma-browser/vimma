// The macOS app-routes smoke (docs/specs/app-routes.md, Tests, "macOS smoke"): its config routes
// the helper app's names as the patched openURLs: passes them, and it refuses to run outside CI.
import { describe, expect, it } from "vitest";
import { parseConfig } from "../../../packages/vimma-core/src/config/config.ts";
import { matchRoute, parseAppList } from "../../../packages/vimma-core/src/config/routes.ts";
import {
  BARE_EXE,
  INHERITED_FROM,
  OPENER_EXE,
  TERMINAL_CHAIN,
  TERMINAL_PAGE,
  vimmaOpenEnv,
  OPENER_ID,
  openerBuildArgs,
  openerInfoPlist,
  refuseOutsideCi,
  smokeConfig,
  stateShows,
} from "../macos-app-routes.ts";

const BASE = "http://127.0.0.1:28471/";

/** The workspace config.toml routes `url` to when opened by `names` (comma-separated). */
function routed(url: string, names: string) {
  const { config, errors } = parseConfig(smokeConfig(BASE));
  expect(errors).toEqual([]);
  const workspaces = (config?.workspaces ?? []).map((w) => w.name);
  return matchRoute(config?.routes ?? [], { url, apps: parseAppList(names) }, { workspaces })
    ?.workspace;
}

describe("the macOS app-routes smoke's config", () => {
  it("routes the opener's bundle identifier to work and its executable name to dev", () => {
    const names = `${OPENER_ID},${OPENER_EXE}`;
    expect(routed(`${BASE}article.html`, names)).toBe("work");
    expect(routed(`${BASE}long.html`, names)).toBe("dev");
  });

  it("routes the unbundled opener's executable name to dev, so a link it names would show", () => {
    expect(routed(`${BASE}form.html`, BARE_EXE)).toBe("dev");
    expect(routed(`${BASE}form.html`, "")).toBe("admin");
  });

  it("routes a link with no names, or other names, to admin by the domain rule", () => {
    expect(routed(`${BASE}article.html`, "")).toBe("admin");
    expect(routed(`${BASE}long.html`, "open")).toBe("admin");
  });

  it("starts in home, a workspace no rule names", () => {
    const { config } = parseConfig(smokeConfig(BASE));
    expect(config?.workspaces[0]?.name).toBe("home");
  });
});

describe("the link opener app", () => {
  it("is a window-less app with its own bundle identifier and executable", () => {
    const plist = openerInfoPlist();
    expect(plist).toContain(`<key>CFBundleIdentifier</key>\n  <string>${OPENER_ID}</string>`);
    expect(plist).toContain(`<key>CFBundleExecutable</key>\n  <string>${OPENER_EXE}</string>`);
    expect(plist).toContain("<key>LSUIElement</key>\n  <true/>");
  });

  it("is built for macOS 13 and later, not for the toolchain's own SDK version", () => {
    const args = openerBuildArgs("/out/link-opener", "/repo/link-opener.swift");
    const target = args.indexOf("-target");
    expect(target).toBeGreaterThanOrEqual(0);
    expect(args[target + 1]).toBe("arm64-apple-macos13.0");
    expect(args.slice(-1)).toEqual(["/repo/link-opener.swift"]);
    expect(args[args.indexOf("-o") + 1]).toBe("/out/link-opener");
  });
});

describe("refuseOutsideCi", () => {
  it("runs only on a GitHub Actions runner, never on a developer's Mac", () => {
    expect(() => refuseOutsideCi({})).toThrow(/only on a CI runner/);
    expect(() => refuseOutsideCi({ CI: "true" })).toThrow(/only on a CI runner/);
    expect(() => refuseOutsideCi({ GITHUB_ACTIONS: "true", CI: "true" })).not.toThrow();
  });
});

describe("stateShows", () => {
  const state = {
    workspace: "work",
    tabs: [
      { url: "about:blank", selected: false },
      { url: `${BASE}article.html`, selected: true },
    ],
  };

  it("is true when the workspace is shown with the link's tab in it", () => {
    expect(stateShows(state, { workspace: "work", url: `${BASE}article.html` })).toBe(true);
  });

  it("is false for another workspace or a missing tab", () => {
    expect(stateShows(state, { workspace: "admin", url: `${BASE}article.html` })).toBe(false);
    expect(stateShows(state, { workspace: "work", url: `${BASE}long.html` })).toBe(false);
    expect(stateShows(null, { workspace: "work", url: `${BASE}article.html` })).toBe(false);
  });
});

// Sub-PR 4: vimma-open in the bundle, run from a chain of stub processes named after a terminal
// and its shell, as a CLI's `BROWSER=vimma-open` runs it.
describe("the vimma-open checks", () => {
  it("run vimma-open under a stub terminal and shell, farthest first", () => {
    expect(TERMINAL_CHAIN).toEqual(["ghostty", "zsh"]);
  });

  it("route the stub terminal's link to dev, whatever runs above the chain", () => {
    // The smoke's node and the runner's processes sit above the stubs, past the terminal.
    expect(routed(TERMINAL_PAGE(BASE), "zsh,ghostty,node,bash,runner.worker")).toBe("dev");
    expect(routed(TERMINAL_PAGE(BASE), "zsh,ghostty")).toBe("dev");
    expect(routed(TERMINAL_PAGE(BASE), "")).toBe("admin");
    expect(routed(TERMINAL_PAGE(BASE), `${OPENER_ID},${OPENER_EXE}`)).toBe("admin");
  });

  it("give vimma-open the test profile, which a forwarded or started Vimma both take", () => {
    expect(
      vimmaOpenEnv("/tmp/p", { PATH: "/usr/bin:/bin", HOME: "/Users/x", VIMMA_FROM: "x" }),
    ).toEqual({
      PATH: "/usr/bin:/bin",
      HOME: "/Users/x",
      XRE_PROFILE_PATH: "/tmp/p",
    });
  });

  it("give the cold start an inherited VIMMA_FROM that would not route the link to dev", () => {
    // Shown in dev, the link proves vimma-open's names replaced the inherited ones (R7).
    expect(INHERITED_FROM).toMatch(/^[a-z0-9][a-z0-9._+-]*$/);
    expect(routed(TERMINAL_PAGE(BASE), INHERITED_FROM)).not.toBe("dev");
    expect(
      vimmaOpenEnv("/tmp/p", { PATH: "/usr/bin:/bin", VIMMA_FROM: "x" }, INHERITED_FROM),
    ).toStrictEqual({
      PATH: "/usr/bin:/bin",
      VIMMA_FROM: INHERITED_FROM,
      XRE_PROFILE_PATH: "/tmp/p",
    });
  });
});
