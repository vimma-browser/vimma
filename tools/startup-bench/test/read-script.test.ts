// READ_SCRIPT, the chrome code a launch reads its timeline with, run against fake chrome globals,
// so that its order of reads is checked without a browser.
import { describe, expect, it } from "vitest";
import { READ_SCRIPT } from "../launch.ts";

/**
 * Runs READ_SCRIPT as Marionette does (its callback is its last argument) with fake globals.
 * FOG answers `initialized` only after `initAfterMs`; a `testGetValue` before that is recorded,
 * as it would deadlock the browser's main thread (toolkit/components/glean/xpcom/nsIFOG.idl).
 */
async function runRead(initAfterMs: number) {
  const startedAt = Date.now();
  const fog = {
    get initialized() {
      return Date.now() - startedAt >= initAfterMs;
    },
  };
  const calls = { earlyTestGetValue: 0 };
  const date = (ms: number) => ({ getTime: () => ms });
  const Services = {
    fog,
    wm: {
      getMostRecentWindow: () => win,
    },
    startup: {
      getStartupInfo: () => ({
        process: date(1000),
        main: date(1010),
        createTopLevelWindow: date(1100),
        firstPaint2: date(1300),
        sessionRestored: date(1400),
      }),
    },
  };
  const win = {
    delayedStartupPromise: Promise.resolve(),
    SessionStore: { promiseAllWindowsRestored: Promise.resolve() },
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
    performance: { getEntriesByName: () => [{ startTime: 50 }] },
    gBrowser: { tabs: [{ linkedPanel: "p", hasAttribute: () => false }] },
  };
  const Glean = {
    browserTimings: {
      startupTimeline: {
        delayedStartupFinished: {
          testGetValue: () => {
            if (!fog.initialized) calls.earlyTestGetValue++;
            return 350;
          },
        },
      },
    },
  };
  const Cu = { loadedESModules: ["chrome://browser/content/vimma/a.mjs"] };
  const ChromeUtils = { getAllDOMProcesses: () => [{}, {}] };
  // READ_SCRIPT is chrome code kept as text for Marionette: this runs that exact text
  const outer = new Function(
    "Services",
    "Glean",
    "Cu",
    "ChromeUtils",
    `return function () {${READ_SCRIPT}};`,
  ) as (...a: unknown[]) => (done: (v: unknown) => void) => void;
  const read = outer(Services, Glean, Cu, ChromeUtils);
  const result = await new Promise<Record<string, unknown>>((resolve) => read(resolve as never));
  return { result, calls };
}

describe("READ_SCRIPT", () => {
  it("reads Glean only once FOG is initialized, as a first start initializes it late", async () => {
    const { result, calls } = await runRead(300);
    expect(calls.earlyTestGetValue).toBe(0);
    expect(result.delayedStartupFinished).toBe(350);
  });

  it("reads every metric when FOG is initialized already", async () => {
    const { result, calls } = await runRead(0);
    expect(calls.earlyTestGetValue).toBe(0);
    expect(result).toMatchObject({
      main: 10,
      sessionRestored: 400,
      delayedStartupFinished: 350,
      tabs: 1,
      loadedTabs: 1,
      contentProcesses: 1,
    });
  });
});
