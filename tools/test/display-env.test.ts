import { describe, expect, it } from "vitest";
import { headedDisplayError, x11Only } from "../display-env.ts";

// A test browser started with DISPLAY on an Xvfb still opened on the desktop's Wayland
// compositor: Firefox prefers Wayland whenever WAYLAND_DISPLAY is set.
describe("x11Only", () => {
  const desktop = {
    HOME: "/home/u",
    DISPLAY: ":117",
    WAYLAND_DISPLAY: "wayland-1",
    WAYLAND_SOCKET: "5",
    GDK_BACKEND: "wayland",
    MOZ_ENABLE_WAYLAND: "1",
  };

  it("drops the Wayland variables and forces GTK and Firefox onto X11", () => {
    expect(x11Only(desktop)).toEqual({
      HOME: "/home/u",
      DISPLAY: ":117",
      GDK_BACKEND: "x11",
      MOZ_ENABLE_WAYLAND: "0",
    });
  });

  it("puts the browser on the display it is given", () => {
    expect(x11Only(desktop, ":101").DISPLAY).toBe(":101");
  });

  it("leaves its argument as it was", () => {
    const env = { ...desktop };
    x11Only(env);
    expect(env).toEqual(desktop);
  });
});

describe("headedDisplayError", () => {
  it("accepts an Xvfb's display on Linux", () => {
    for (const DISPLAY of [":100", ":117", ":5", ":117.0"])
      expect(headedDisplayError({ DISPLAY }, "linux")).toBeNull();
  });

  it("refuses a Linux run with no X display", () => {
    for (const env of [{}, { DISPLAY: "" }])
      expect(headedDisplayError(env, "linux")).toMatch(/no X display.*Xvfb :100/s);
  });

  it("refuses the desktop's own display :0", () => {
    for (const DISPLAY of [":0", ":0.0", "localhost:0"])
      expect(headedDisplayError({ DISPLAY }, "linux")).toMatch(/desktop.*Xvfb :100/s);
  });

  // The macOS build draws with Cocoa: DISPLAY means nothing to it.
  it("does not check macOS", () => {
    expect(headedDisplayError({}, "darwin")).toBeNull();
  });
});
