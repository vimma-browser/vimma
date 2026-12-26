import { describe, expect, it } from "vitest";
import { childEnv, expectSafeBrowsingKey, mochitestCommand } from "../mochitest.ts";

const ENGINE = "/repo/engine/";
const TESTS = "browser/base/zen-components/tests/browser/";
/** These expectations are Linux's; macOS adds a sandbox flag (below). */
const LINUX = { platform: "linux" };
/** No D-Bus session bus for the test browser (issue #1837). */
const NO_BUS = { DBUS_SESSION_BUS_ADDRESS: "disabled:" };

describe("mochitestCommand", () => {
  it("runs the whole suite headless by default, against the full build", () => {
    const { args, env } = mochitestCommand([], ENGINE, undefined, LINUX);
    expect(args).toEqual(["mochitest", "--headless", TESTS]);
    expect(env).toEqual(NO_BUS);
  });

  it("maps repo paths under the engine's symlinked tests/", () => {
    const { args } = mochitestCommand(
      ["./tests/browser/browser_vimma_key_capture.js"],
      ENGINE,
      undefined,
      LINUX,
    );
    expect(args.at(-1)).toBe(`${TESTS}browser_vimma_key_capture.js`);
  });

  it("maps a test's .ts source to the .js name the harness loads (ADR-029, decision 6)", () => {
    const { args } = mochitestCommand(
      ["tests/browser/browser_vimma_key_capture.ts", "tests/browser/head.d.ts"],
      ENGINE,
      undefined,
      LINUX,
    );
    expect(args.slice(-2)).toEqual([`${TESTS}browser_vimma_key_capture.js`, `${TESTS}head.d.ts`]);
  });

  it("drops --headless with --headed and passes other flags through", () => {
    const { args } = mochitestCommand(
      ["--headed", "--verbose", "tests/browser/"],
      ENGINE,
      undefined,
      LINUX,
    );
    expect(args).toEqual(["mochitest", "--verbose", TESTS]);
  });

  it("with --artifact uses the artifact mozconfig and our application.ini (ADR-010)", () => {
    const { args, env } = mochitestCommand(
      ["--artifact", "tests/browser/"],
      ENGINE,
      undefined,
      LINUX,
    );
    expect(env).toEqual({ MOZCONFIG: "/repo/engine/mozconfig.artifact", ...NO_BUS });
    expect(args).toEqual([
      "mochitest",
      "--headless",
      "--setenv=XUL_APP_FILE=/repo/engine/obj-artifact/dist/bin/browser/application.ini",
      TESTS,
    ]);
  });

  it("passes the Safe Browsing key expectation to the browser (spec m0-safebrowsing-key)", () => {
    expect(mochitestCommand([], ENGINE, true, LINUX).args).toEqual([
      "mochitest",
      "--headless",
      "--setenv=VIMMA_EXPECT_SAFEBROWSING_KEY=1",
      TESTS,
    ]);
    expect(mochitestCommand(["--artifact"], ENGINE, false, LINUX).args).toContain(
      "--setenv=VIMMA_EXPECT_SAFEBROWSING_KEY=0",
    );
  });
});

// Issue #1837: a test run's notifications reached the developer's desktop over its session bus.
describe("mochitestCommand and the desktop's D-Bus", () => {
  it("keeps the test browser off the desktop's session bus", () => {
    for (const argv of [[], ["--artifact"], ["--headed", "tests/browser/"]]) {
      const { env } = mochitestCommand(argv, ENGINE, undefined, LINUX);
      expect(env).toMatchObject(NO_BUS);
    }
  });

  // With alerts.useSystemBackend=false, Firefox's own alert window opened in the test browser
  // and failed browser_vimma_agent_apis_write.js's window, vsync and focus checks; with no
  // notification server on the bus, the system backend shows nothing anywhere.
  it("leaves Firefox's notification backend as it is", () => {
    for (const argv of [[], ["--artifact"]])
      expect(mochitestCommand(argv, ENGINE, undefined, LINUX).args.join(" ")).not.toContain(
        "alerts.",
      );
  });

  it("with --desktop-dbus keeps the caller's bus (the keyring test's Secret Service)", () => {
    const { args, env } = mochitestCommand(
      ["--desktop-dbus", "tests/browser/browser_vimma_agent_store_keyring.js"],
      ENGINE,
      undefined,
      LINUX,
    );
    expect(env).toEqual({});
    expect(args).not.toContain("--desktop-dbus");
    expect(args).toEqual([
      "mochitest",
      "--headless",
      `${TESTS}browser_vimma_agent_store_keyring.js`,
    ]);
    const kept = childEnv({ DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1/bus" }, env);
    expect(kept.DBUS_SESSION_BUS_ADDRESS).toBe("unix:path=/run/user/1/bus");
  });

  it("replaces the caller's bus address in the browser's environment", () => {
    const { env } = mochitestCommand([], ENGINE, undefined, LINUX);
    const out = childEnv({ DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1/bus" }, env);
    expect(out.DBUS_SESSION_BUS_ADDRESS).toBe("disabled:");
  });
});

// Issue #2443: a test erased from TypeScript is a real file under engine/, not surfer's link into
// the checkout, so the tests that read the repository take its path from the run instead.
describe("mochitestCommand and the repository path", () => {
  it("passes the checkout's path to the browser as VIMMA_REPO", () => {
    for (const argv of [[], ["--artifact"], ["--headed", "tests/browser/"]]) {
      const { args } = mochitestCommand(argv, ENGINE, undefined, { ...LINUX, repo: "/repo" });
      expect(args).toContain("--setenv=VIMMA_REPO=/repo");
      expect(args.indexOf("--setenv=VIMMA_REPO=/repo")).toBeLessThan(args.indexOf(TESTS));
    }
  });

  it("passes it on macOS too", () => {
    const { args } = mochitestCommand(["--artifact"], ENGINE, undefined, {
      platform: "darwin",
      src: "/Users/u/vimma/src",
      repo: "/Users/u/vimma",
    });
    expect(args).toContain("--setenv=VIMMA_REPO=/Users/u/vimma");
  });
});

describe("mochitestCommand on macOS", () => {
  const SRC = "/Users/u/vimma/src";

  it("lets the mac content sandbox read the repo's src/, which engine/ links to", () => {
    const { args } = mochitestCommand([], ENGINE, undefined, { platform: "darwin", src: SRC });
    expect(args).toEqual([
      "mochitest",
      "--headless",
      "--sandbox-read-whitelist=/Users/u/vimma/src",
      TESTS,
    ]);
    const artifact = mochitestCommand(["--artifact"], ENGINE, undefined, {
      platform: "darwin",
      src: SRC,
    });
    expect(artifact.args).toContain("--sandbox-read-whitelist=/Users/u/vimma/src");
  });

  it("runs the artifact build's front end from inside the .app", () => {
    // ExtensionProtocolHandler serves a built-in add-on's linked files only when the add-on
    // lies under the GRE directory, Contents/Resources here; dist/bin/browser is outside it.
    const { args } = mochitestCommand(["--artifact"], ENGINE, undefined, {
      platform: "darwin",
      src: SRC,
    });
    expect(args).toContain(
      "--setenv=XUL_APP_FILE=/repo/engine/obj-artifact/dist/Vimma.app/Contents/Resources/browser/application.ini",
    );
  });

  it("adds nothing on Linux, whose runs already pass without it", () => {
    const { args } = mochitestCommand([], ENGINE, undefined, { platform: "linux", src: SRC });
    expect(args).toEqual(["mochitest", "--headless", TESTS]);
  });
});

describe("expectSafeBrowsingKey", () => {
  const HOME = "/home/u";
  const DEFAULT = "/home/u/.config/vimma/keys/safebrowsing";
  const exists = (files: string[]) => (p: string) => files.includes(p);

  it("expects a key when the default key file exists", () => {
    expect(expectSafeBrowsingKey({}, HOME, exists([DEFAULT]))).toBe(true);
    expect(expectSafeBrowsingKey({}, HOME, exists([]))).toBe(false);
  });

  it("uses VIMMA_SAFEBROWSING_KEYFILE instead of the default path, as the mozconfig does", () => {
    const env = { VIMMA_SAFEBROWSING_KEYFILE: "/tmp/k" };
    expect(expectSafeBrowsingKey(env, HOME, exists(["/tmp/k"]))).toBe(true);
    expect(expectSafeBrowsingKey(env, HOME, exists([DEFAULT]))).toBe(false);
  });

  it("lets VIMMA_EXPECT_SAFEBROWSING_KEY override (the nightly deletes its key file before tests)", () => {
    expect(expectSafeBrowsingKey({ VIMMA_EXPECT_SAFEBROWSING_KEY: "1" }, HOME, exists([]))).toBe(
      true,
    );
    expect(
      expectSafeBrowsingKey({ VIMMA_EXPECT_SAFEBROWSING_KEY: "0" }, HOME, exists([DEFAULT])),
    ).toBe(false);
  });
});

// docs/specs/private-swap.md: a test browser must never reach the developer's own Hyprland,
// even with --headed; browser_vimma_private_swap.ts brings its own fake.
describe("childEnv", () => {
  it("drops HYPRLAND_INSTANCE_SIGNATURE and keeps the rest", () => {
    const env = childEnv(
      { HOME: "/home/u", HYPRLAND_INSTANCE_SIGNATURE: "abc_1", XDG_RUNTIME_DIR: "/run/user/1" },
      { MOZCONFIG: "/m" },
    );
    expect(env).toEqual({
      HOME: "/home/u",
      XDG_RUNTIME_DIR: "/run/user/1",
      MOZCONFIG: "/m",
      GDK_BACKEND: "x11",
      MOZ_ENABLE_WAYLAND: "0",
    });
  });

  // An --headed run with DISPLAY on an Xvfb opened on the desktop's Wayland compositor instead.
  it("keeps the browser off Wayland, on the X display it is given", () => {
    const env = childEnv(
      {
        DISPLAY: ":117",
        WAYLAND_DISPLAY: "wayland-1",
        WAYLAND_SOCKET: "5",
        GDK_BACKEND: "wayland",
      },
      {},
    );
    expect(env.WAYLAND_DISPLAY).toBeUndefined();
    expect(env.WAYLAND_SOCKET).toBeUndefined();
    expect(env).toMatchObject({ DISPLAY: ":117", GDK_BACKEND: "x11", MOZ_ENABLE_WAYLAND: "0" });
  });
});
