// docs/specs/update-notices.md: when a check is due at startup, the one-time message per new
// version, and the once-per-session question for a security update. Pure rules; no clock.
import { describe, test, expect } from "vitest";
import {
  CHECK_RETRY_MS,
  MAX_APPIMAGE_RETRIES,
  QUESTION_HINT,
  RESTART_HINT,
  RESTART_REASK_MS,
  announcement,
  appImageRetryAt,
  checkDue,
  questionAnswer,
  restartQuestion,
  savedTries,
  triesAfter,
  securityQuestion,
  shouldAsk,
  shouldAskRestart,
} from "../src/updates/update-notices.ts";
import type { Offer } from "../src/updates/updates.ts";

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 9, 17, 12);

const offer = (o: Partial<Offer> = {}) => ({
  appVersion: "158.0.2",
  buildId: "20261017000000",
  displayVersion: "0.1.3",
  detailsUrl: "https://github.com/vimma-browser/vimma/releases/tag/v0.1.3",
  urgent: false,
  advisories: [],
  assets: {},
  ...o,
});

describe("checkDue (a check at startup and on the hourly timer)", () => {
  const base = {
    enabled: true,
    installType: "tarball" as const,
    okAt: null,
    triedAt: null,
    now: NOW,
    intervalSeconds: 43200,
  };

  test("never checked: due", () => {
    expect(checkDue(base)).toBe(true);
  });

  test("a successful check within the interval: not due", () => {
    expect(checkDue({ ...base, okAt: NOW - 11 * HOUR, triedAt: NOW - 11 * HOUR })).toBe(false);
  });

  test("the last successful check is older than the interval: due", () => {
    expect(checkDue({ ...base, okAt: NOW - 12 * HOUR, triedAt: NOW - 12 * HOUR })).toBe(true);
    expect(checkDue({ ...base, okAt: NOW - 30 * 24 * HOUR, triedAt: NOW - 30 * 24 * HOUR })).toBe(
      true,
    );
  });

  test("a failed attempt does not count as a check, but is not retried within 10 minutes", () => {
    expect(CHECK_RETRY_MS).toBe(600_000);
    const stale = { ...base, okAt: NOW - 13 * HOUR };
    expect(checkDue({ ...stale, triedAt: NOW - 11 * 60_000 })).toBe(true);
    expect(checkDue({ ...stale, triedAt: NOW - 9 * 60_000 })).toBe(false);
    expect(checkDue({ ...base, okAt: null, triedAt: NOW - 60_000 })).toBe(false);
  });

  test("a clock set back before the last check: due, so a wrong clock never stops checks", () => {
    expect(checkDue({ ...base, okAt: NOW + 5 * HOUR, triedAt: NOW + 5 * HOUR })).toBe(true);
  });

  test("the interval is at least an hour, as the timer polls hourly", () => {
    const at = { ...base, okAt: NOW - 30 * 60_000, triedAt: NOW - 30 * 60_000 };
    expect(checkDue({ ...at, intervalSeconds: 60 })).toBe(false);
    expect(checkDue({ ...at, intervalSeconds: 0 })).toBe(false);
  });

  test("checks off or a source build: never due", () => {
    expect(checkDue({ ...base, enabled: false })).toBe(false);
    expect(checkDue({ ...base, installType: "source" })).toBe(false);
  });
});

describe("appImageRetryAt (an AppImage tries its offer again without waiting 12 hours)", () => {
  const BUILD = "20261017000000";
  const base = {
    enabled: true,
    installType: "appimage" as const,
    offerBuildId: BUILD as string | null,
    verifiedBuildId: null as string | null,
    replacement: { stage: "none" as const, buildId: null as string | null, retry: false },
    triedAt: (NOW - HOUR) as number | null,
    now: NOW,
  };

  test("a saved offer this process has not verified: a check is due now", () => {
    expect(appImageRetryAt(base)).toBe(NOW - HOUR + CHECK_RETRY_MS);
    expect(appImageRetryAt(base)! <= NOW).toBe(true);
    expect(appImageRetryAt({ ...base, triedAt: null })).toBe(NOW);
  });

  test("a check within 10 minutes: due once they have passed, not before", () => {
    expect(appImageRetryAt({ ...base, triedAt: NOW - 60_000 })).toBe(NOW - 60_000 + CHECK_RETRY_MS);
  });

  test("a last check in the future (the clock was set back): due now", () => {
    expect(appImageRetryAt({ ...base, triedAt: NOW + HOUR })).toBe(NOW);
  });

  test("a replacement that failed in a way worth retrying: due again", () => {
    const failed = {
      ...base,
      verifiedBuildId: BUILD,
      replacement: { stage: "none" as const, buildId: BUILD, retry: true },
    };
    expect(appImageRetryAt(failed)).toBe(NOW - HOUR + CHECK_RETRY_MS);
  });

  test("a failure no retry mends (a wrong hash, a folder it cannot write): nothing", () => {
    const failed = {
      ...base,
      verifiedBuildId: BUILD,
      replacement: { stage: "none" as const, buildId: BUILD, retry: false },
    };
    expect(appImageRetryAt(failed)).toBe(null);
  });

  test("a download under way, a file already replaced, or a verified offer not tried: nothing", () => {
    const verified = { ...base, verifiedBuildId: BUILD };
    expect(
      appImageRetryAt({
        ...verified,
        replacement: { stage: "pending", buildId: BUILD, retry: false },
      }),
    ).toBe(null);
    expect(
      appImageRetryAt({
        ...verified,
        replacement: { stage: "staged", buildId: BUILD, retry: false },
      }),
    ).toBe(null);
    // The host starts that replacement itself; no check is needed for it.
    expect(appImageRetryAt(verified)).toBe(null);
  });

  test("an offer refused in an earlier session: left to the 12-hour check, not every start", () => {
    const tries = { buildId: BUILD, failures: 1, refused: true };
    expect(appImageRetryAt({ ...base, tries })).toBe(null);
  });

  test("three failed downloads of the offer: no more retries of its own", () => {
    expect(MAX_APPIMAGE_RETRIES).toBe(3);
    const failed = {
      ...base,
      verifiedBuildId: BUILD,
      replacement: { stage: "none" as const, buildId: BUILD, retry: true },
    };
    const tries = (failures: number) => ({ buildId: BUILD, failures, refused: false });
    expect(appImageRetryAt({ ...failed, tries: tries(2) })).not.toBe(null);
    expect(appImageRetryAt({ ...failed, tries: tries(3) })).toBe(null);
    expect(appImageRetryAt({ ...base, tries: tries(3) })).toBe(null);
  });

  test("tries saved for another build do not count", () => {
    const tries = { buildId: "20261001000000", failures: 9, refused: true };
    expect(appImageRetryAt({ ...base, tries })).not.toBe(null);
  });

  test("no offer, checks off, or another install type: nothing", () => {
    expect(appImageRetryAt({ ...base, offerBuildId: null })).toBe(null);
    expect(appImageRetryAt({ ...base, enabled: false })).toBe(null);
    expect(appImageRetryAt({ ...base, installType: "tarball" })).toBe(null);
    expect(appImageRetryAt({ ...base, installType: "deb" })).toBe(null);
  });
});

describe("savedTries and triesAfter (failed AppImage downloads across restarts)", () => {
  test("the pref's form only; anything else is none", () => {
    const ok = { buildId: "20261017000000", failures: 2, refused: false };
    expect(savedTries(ok)).toEqual(ok);
    for (const bad of [
      null,
      "x",
      [ok],
      { ...ok, buildId: "2026" },
      { ...ok, buildId: ["20261017000000"] },
      { ...ok, failures: -1 },
      { ...ok, failures: 1.5 },
      { ...ok, refused: "no" },
    ]) {
      expect(savedTries(bad)).toBe(null);
    }
  });

  test("a failure counts for its build; a refusal stays", () => {
    const one = triesAfter(null, "20261017000000", false);
    expect(one).toEqual({ buildId: "20261017000000", failures: 1, refused: false });
    const two = triesAfter(one, "20261017000000", true);
    expect(two).toEqual({ buildId: "20261017000000", failures: 2, refused: true });
    expect(triesAfter(two, "20261017000000", false).refused).toBe(true);
    expect(triesAfter(two, "20261101000000", false)).toEqual({
      buildId: "20261101000000",
      failures: 1,
      refused: false,
    });
  });
});

describe("announcement (the one-time message per new version)", () => {
  const base = {
    enabled: true,
    installType: "deb" as const,
    offer: offer(),
    announced: "",
  };

  test("a version not announced yet: the message, naming :update", () => {
    expect(announcement(base)).toBe("Vimma 0.1.3 is available · :update shows the command");
  });

  test("a security release says so", () => {
    expect(announcement({ ...base, offer: offer({ urgent: true }) })).toBe(
      "Vimma 0.1.3 fixes security issues · :update shows the command",
    );
  });

  test("the same version again: nothing", () => {
    expect(announcement({ ...base, announced: "0.1.3" })).toBeNull();
    expect(
      announcement({ ...base, announced: "0.1.3", offer: offer({ urgent: true }) }),
    ).toBeNull();
  });

  test("a newer version than the one announced: the message again", () => {
    expect(announcement({ ...base, announced: "0.1.2" })).toBe(
      "Vimma 0.1.3 is available · :update shows the command",
    );
  });

  test("an AppImage that is downloading its update waits; once replaced, it says restart", () => {
    const appimage = { ...base, installType: "appimage" as const };
    expect(announcement({ ...appimage, stage: "pending" })).toBeNull();
    expect(announcement({ ...appimage, stage: "staged" })).toBe(
      "Vimma 0.1.3 is installed · restart Vimma to use it",
    );
    expect(announcement({ ...appimage, stage: "staged", offer: offer({ urgent: true }) })).toBe(
      "Vimma 0.1.3 fixes security issues · restart Vimma to use it",
    );
    // The replacement failed: the AppImage gets the command, as before.
    expect(announcement({ ...appimage, stage: "none" })).toBe(
      "Vimma 0.1.3 is available · :update shows the command",
    );
  });

  // Spec flatpak, decision 10: the command is fixed and short, so the message names it.
  test("a Flatpak names flatpak update, for an ordinary and a security release", () => {
    const flatpak = { ...base, installType: "flatpak" as const };
    expect(announcement(flatpak)).toBe(
      "Vimma 0.1.3 is available · run flatpak update dev.vimma.browser",
    );
    expect(announcement({ ...flatpak, offer: offer({ urgent: true }) })).toBe(
      "Vimma 0.1.3 fixes security issues · run flatpak update dev.vimma.browser",
    );
  });

  // Spec nix-package, decision 7: no one command fits every Nix install, so the message keeps
  // pointing at :update, which shows the text and the profile's command.
  test("a Nix install's message points to :update, for an ordinary and a security release", () => {
    const nix = { ...base, installType: "nix" as const };
    expect(announcement(nix)).toBe("Vimma 0.1.3 is available · :update shows the command");
    expect(announcement({ ...nix, offer: offer({ urgent: true }) })).toBe(
      "Vimma 0.1.3 fixes security issues · :update shows the command",
    );
  });

  test("no offer, checks off or a source build: nothing", () => {
    expect(announcement({ ...base, offer: null })).toBeNull();
    expect(announcement({ ...base, enabled: false })).toBeNull();
    expect(announcement({ ...base, installType: "source" })).toBeNull();
  });
});

describe("shouldAsk (the security question, once per session)", () => {
  const base = {
    enabled: true,
    installType: "tarball" as const,
    offer: offer({ urgent: true }),
    asked: [] as string[],
    privateWindow: false,
  };

  test("an urgent offer not asked about in this session: ask", () => {
    expect(shouldAsk(base)).toBe(true);
  });

  test("asked about already in this session: not again", () => {
    expect(shouldAsk({ ...base, asked: ["0.1.3"] })).toBe(false);
  });

  test("a newer urgent version in the same session: ask about it", () => {
    expect(shouldAsk({ ...base, asked: ["0.1.2"] })).toBe(true);
  });

  test("an ordinary release never asks", () => {
    expect(shouldAsk({ ...base, offer: offer() })).toBe(false);
    expect(shouldAsk({ ...base, offer: null })).toBe(false);
  });

  test("an AppImage that replaces its file itself is not asked to show a command", () => {
    expect(shouldAsk({ ...base, installType: "appimage", stage: "pending" })).toBe(false);
    expect(shouldAsk({ ...base, installType: "appimage", stage: "staged" })).toBe(false);
    expect(shouldAsk({ ...base, installType: "appimage", stage: "none" })).toBe(true);
  });

  test("checks off, a source build or a private window: never", () => {
    expect(shouldAsk({ ...base, enabled: false })).toBe(false);
    expect(shouldAsk({ ...base, installType: "source" })).toBe(false);
    expect(shouldAsk({ ...base, privateWindow: true })).toBe(false);
  });
});

describe("the question and its keys", () => {
  test("the question names the version and ends in (y/N)", () => {
    expect(securityQuestion(offer({ urgent: true }))).toBe(
      "Vimma 0.1.3 fixes security issues. Show the update command? (y/N)",
    );
    expect(QUESTION_HINT).toBe("y show · n or Esc: not this session");
  });

  test("y or Y shows the steps; n, Esc, Enter and any other key dismiss", () => {
    expect(questionAnswer("y")).toBe("yes");
    expect(questionAnswer("Y")).toBe("yes");
    expect(questionAnswer("shift+y")).toBe("yes");
    for (const key of ["n", "N", "escape", "enter", "j", ":", "space"]) {
      expect(questionAnswer(key)).toBe("no");
    }
  });
});

describe("shouldAskRestart (the restart question for an installed security update)", () => {
  const base = {
    enabled: true,
    installType: "appimage" as const,
    offer: offer({ urgent: true }),
    stage: "staged" as const,
    dismissed: {} as Record<string, number>,
    now: NOW,
    privateWindow: false,
  };

  test("an urgent update in place, not asked about in this session: ask", () => {
    expect(shouldAskRestart(base)).toBe(true);
  });

  test("only once it is installed: not while it downloads, not for an offer alone", () => {
    expect(shouldAskRestart({ ...base, stage: "pending" })).toBe(false);
    expect(shouldAskRestart({ ...base, stage: "none" })).toBe(false);
  });

  test("an ordinary update in place never asks: the status bar says it applies on restart", () => {
    expect(shouldAskRestart({ ...base, offer: offer() })).toBe(false);
    expect(shouldAskRestart({ ...base, offer: null })).toBe(false);
  });

  test("answered in this session: asked again 24 hours later, not sooner", () => {
    const at = NOW - RESTART_REASK_MS + 1;
    expect(shouldAskRestart({ ...base, dismissed: { "0.1.3": at } })).toBe(false);
    expect(shouldAskRestart({ ...base, dismissed: { "0.1.3": NOW - RESTART_REASK_MS } })).toBe(
      true,
    );
    expect(RESTART_REASK_MS).toBe(24 * HOUR);
  });

  test("a clock set back since the answer asks again, so a wrong clock never silences it", () => {
    expect(shouldAskRestart({ ...base, dismissed: { "0.1.3": NOW + HOUR } })).toBe(true);
  });

  test("a newer urgent version is a new question", () => {
    expect(shouldAskRestart({ ...base, dismissed: { "0.1.2": NOW } })).toBe(true);
  });

  test("checks off, a source build or a private window: never", () => {
    expect(shouldAskRestart({ ...base, enabled: false })).toBe(false);
    expect(shouldAskRestart({ ...base, installType: "source" })).toBe(false);
    expect(shouldAskRestart({ ...base, privateWindow: true })).toBe(false);
  });

  test("the restart question replaces the steps question once the update is in place", () => {
    const asked = [] as string[];
    const steps = { ...base, asked, stage: "staged" as const };
    expect(shouldAsk(steps)).toBe(false);
    expect(shouldAskRestart(base)).toBe(true);
  });
});

describe("the restart question", () => {
  test("names the version, says the tabs come back and ends in (y/N) (Behaviour 6)", () => {
    expect(restartQuestion(offer({ urgent: true }), { privateTabs: false, tabsKept: true })).toBe(
      "Security update 0.1.3 is ready. Restart now? Tabs come back. (y/N)",
    );
    expect(RESTART_HINT).toBe("y restart · n or Esc: not now");
  });

  test("with private tabs open it says they will close", () => {
    expect(restartQuestion(offer({ urgent: true }), { privateTabs: true, tabsKept: true })).toBe(
      "Security update 0.1.3 is ready. Restart now? Tabs come back. Private tabs will close. (y/N)",
    );
  });

  test("when the restart keeps no tab (history cleared on close), it says so", () => {
    for (const privateTabs of [false, true]) {
      expect(restartQuestion(offer({ urgent: true }), { privateTabs, tabsKept: false })).toBe(
        "Security update 0.1.3 is ready. Restart now? Tabs will not come back. (y/N)",
      );
    }
  });
});

// Edges the weekly mutation run (#1119) found unpinned (UP4: no burst of requests, and a wrong
// clock never stops checks or silences the restart question).
describe("checkDue and shouldAskRestart at their boundaries", () => {
  const due = {
    enabled: true,
    installType: "tarball" as const,
    okAt: null,
    triedAt: null,
    now: NOW,
    intervalSeconds: 43200,
  };

  test("an attempt this very moment holds the next; exactly CHECK_RETRY_MS later, one is due", () => {
    expect(checkDue({ ...due, triedAt: NOW })).toBe(false);
    expect(checkDue({ ...due, triedAt: NOW - CHECK_RETRY_MS })).toBe(true);
  });

  test("a successful check this very moment: not due; one in the future: due", () => {
    expect(checkDue({ ...due, okAt: NOW })).toBe(false);
    expect(checkDue({ ...due, okAt: NOW + HOUR })).toBe(true);
  });

  test("with no attempt at all a check is due, even with a clock near the epoch", () => {
    expect(checkDue({ ...due, now: 1000 })).toBe(true);
  });

  const ask = {
    enabled: true,
    installType: "appimage" as const,
    offer: offer({ urgent: true }),
    stage: "staged" as const,
    now: NOW,
    privateWindow: false,
  };

  test("not answered in this session: ask, even for a version named like an object key", () => {
    expect(shouldAskRestart({ ...ask, dismissed: {} })).toBe(true);
    const named = offer({ urgent: true, displayVersion: "constructor" });
    expect(shouldAskRestart({ ...ask, offer: named, dismissed: {} })).toBe(true);
  });

  test("a version listed with no answer time is not answered: ask", () => {
    const noTime = { "0.1.3": undefined as unknown as number };
    expect(shouldAskRestart({ ...ask, dismissed: noTime })).toBe(true);
  });

  test("answered at this very moment: not again yet", () => {
    expect(shouldAskRestart({ ...ask, dismissed: { "0.1.3": NOW } })).toBe(false);
  });
});
