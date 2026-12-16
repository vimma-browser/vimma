// docs/specs/whats-new.md: after an update, whether to say once that Vimma is a new version, what
// the seen version becomes, and how :whatsnew groups the bundled releases. Pure rules; the host
// brings the prefs, the windows and the bundled notes.
import { describe, expect, test } from "vitest";
import {
  BUNDLED_RELEASES,
  SEEN_PREF,
  issueUrl,
  lineParts,
  messageMayShow,
  releaseUrl,
  whatsNewMessage,
  whatsNewPage,
  whatsNewStart,
} from "../../src/updates/whats-new.ts";
import type { Release } from "../../src/updates/whats-new.ts";
import { getAction } from "../../src/keys/actions.ts";
import { completeCommandLine, parseCommandLine } from "../../src/keys/cmdline.ts";
import { compileKeymap } from "../../src/keys/keymap.ts";

const rel = (version: string, ...highlights: string[]): Release => ({ version, highlights });

// Newest first, as CHANGELOG.md: 0.3.1 and 0.2.9 have hand-written lines, 0.3.0 and 0.2.8 do not.
const RELEASES = [
  rel("0.3.1", "Tabs can be pinned"),
  rel("0.3.0"),
  rel("0.2.9", "A new key"),
  rel("0.2.8"),
  rel("0.2.7", "The start page shows the time"),
];

const start = (o: Partial<Parameters<typeof whatsNewStart>[0]> = {}) =>
  whatsNewStart({
    running: "0.3.1",
    seen: "0.2.7",
    newProfile: false,
    installType: "tarball",
    releases: RELEASES,
    ...o,
  });

describe("the names the host uses", () => {
  test("the seen-version pref is the spec's, and no feature pref is left", async () => {
    // docs/specs/whats-new.md decision 18: Delivery 6 removes vimma.feature.whatsNew.
    expect(Object.keys(await import("../../src/updates/whats-new.ts"))).not.toContain(
      "FEATURE_PREF",
    );
    expect(SEEN_PREF).toBe("vimma.whatsnew.seen");
    expect(BUNDLED_RELEASES).toBe(20);
  });
});

describe("whatsNewStart", () => {
  test("a new profile records the running version and announces nothing (behaviour 2)", () => {
    expect(start({ seen: "", newProfile: true })).toEqual({ record: "0.3.1", announce: null });
  });

  test("a new profile with a seen version already is compared as any other", () => {
    expect(start({ newProfile: true }).announce).toEqual({
      count: 4,
      text: "Vimma 0.3.1 · :whatsnew shows what changed in 4 releases",
    });
  });

  test("a newer running version announces once, counting the releases since the seen one", () => {
    expect(start()).toEqual({
      record: null,
      announce: { count: 4, text: "Vimma 0.3.1 · :whatsnew shows what changed in 4 releases" },
    });
  });

  test("one release since the seen version gives no count", () => {
    expect(start({ seen: "0.3.0" })).toEqual({
      record: null,
      announce: { count: 1, text: "Vimma 0.3.1 · :whatsnew shows what changed" },
    });
  });

  test("the releases' order in the list does not change the answer", () => {
    expect(start({ releases: [...RELEASES].reverse() })).toEqual(start());
  });

  test("an equal version announces nothing and records nothing (behaviour 6)", () => {
    expect(start({ seen: "0.3.1" })).toEqual({ record: null, announce: null });
  });

  test("a downgrade resets the seen version silently (behaviour 6)", () => {
    expect(start({ running: "0.2.9", seen: "0.3.1" })).toEqual({
      record: "0.2.9",
      announce: null,
    });
  });

  test("releases without a hand-written line announce nothing and keep the seen version", () => {
    // decision 10: 0.3.0 alone holds no hand-written line
    expect(start({ running: "0.3.0", seen: "0.2.9" })).toEqual({ record: null, announce: null });
    // two silent releases in a row: the seen version stays at the older one
    const releases = [rel("0.3.0"), rel("0.2.9"), rel("0.2.8", "A line")];
    expect(start({ running: "0.3.0", seen: "0.2.8", releases })).toEqual({
      record: null,
      announce: null,
    });
  });

  test("a later release with a line counts the silent releases it skipped", () => {
    // after 0.3.0 came silently on 0.2.9, 0.3.1 counts both
    expect(start({ seen: "0.2.9" }).announce?.count).toBe(2);
  });

  test("a line in the seen release or an older one does not trigger the message", () => {
    expect(start({ running: "0.2.8", seen: "0.2.7" }).announce).toBeNull();
  });

  test("a line in a bundled release newer than the running one does not trigger it", () => {
    expect(start({ running: "0.3.0", seen: "0.2.9" }).announce).toBeNull();
  });

  test("a hand-written line in an older unseen release triggers it", () => {
    expect(start({ running: "0.3.0", seen: "0.2.8" }).announce).toEqual({
      count: 2,
      text: "Vimma 0.3.0 · :whatsnew shows what changed in 2 releases",
    });
  });

  test("the setting off announces nothing and still records (behaviour 7)", () => {
    expect(start({ enabled: false })).toEqual({ record: "0.3.1", announce: null });
  });

  test("the setting off keeps the seen version where no message was due", () => {
    expect(start({ enabled: false, running: "0.3.0", seen: "0.2.9" })).toEqual({
      record: null,
      announce: null,
    });
  });

  test("the setting defaults to on (decision 11)", () => {
    expect(start({ enabled: undefined }).announce).not.toBeNull();
    expect(start({ enabled: true })).toEqual(start());
  });

  test("a source build announces nothing and records as with the setting off (behaviour 8)", () => {
    expect(start({ installType: "source" })).toEqual({ record: "0.3.1", announce: null });
    expect(start({ installType: "source", seen: "" })).toEqual({ record: "0.3.1", announce: null });
  });

  test("every packaged install type announces", () => {
    for (const installType of ["appimage", "deb", "flatpak", "nix", "homebrew"] as const) {
      expect(start({ installType }).announce?.count).toBe(4);
    }
  });

  test("a profile from before the feature is told once without a count (behaviour 10)", () => {
    expect(start({ seen: "" })).toEqual({
      record: null,
      announce: { count: null, text: "Vimma 0.3.1 · :whatsnew shows what changed" },
    });
  });

  test("it is told whatever lines the running release holds", () => {
    expect(start({ seen: "", running: "0.3.0" }).announce).toEqual({
      count: null,
      text: "Vimma 0.3.0 · :whatsnew shows what changed",
    });
    expect(start({ seen: "", releases: [] }).announce?.count).toBeNull();
  });

  test("an unparsable seen version counts as a missing one", () => {
    for (const seen of ["garbage", "0.3", "v0.3.0", " 0.3.0", "0.3.0\n", "1.2.3.4"]) {
      expect(start({ seen })).toEqual(start({ seen: "" }));
    }
  });

  test("the setting off or a source build records for a profile from before the feature", () => {
    expect(start({ seen: "", enabled: false })).toEqual({ record: "0.3.1", announce: null });
    expect(start({ seen: "x", installType: "source" })).toEqual({
      record: "0.3.1",
      announce: null,
    });
  });

  test("an unparsable running version does nothing", () => {
    expect(start({ running: "" })).toEqual({ record: null, announce: null });
    expect(start({ running: "dev", seen: "", newProfile: true })).toEqual({
      record: null,
      announce: null,
    });
  });

  test("a pre-release is older than its release", () => {
    expect(start({ running: "0.3.1-nightly.2", seen: "0.3.1" })).toEqual({
      record: "0.3.1-nightly.2",
      announce: null,
    });
  });

  test("a seen version older than the bundle counts the releases it does not carry", () => {
    // 0.2.7 is the oldest bundled; 0.2.2 to 0.2.6 are five more releases
    expect(start({ seen: "0.2.1" }).announce).toEqual({
      count: 10,
      text: "Vimma 0.3.1 · :whatsnew shows what changed in 10 releases",
    });
  });

  test("a bundled release with a version that cannot be compared is left out", () => {
    const releases = [rel("Unreleased", "Not out yet"), ...RELEASES];
    expect(start({ releases })).toEqual(start());
    expect(start({ running: "0.3.0", seen: "0.2.9", releases })).toEqual({
      record: null,
      announce: null,
    });
  });
});

describe("whatsNewMessage", () => {
  test("names the version, and the count from two releases on", () => {
    expect(whatsNewMessage("0.3.1", null)).toBe("Vimma 0.3.1 · :whatsnew shows what changed");
    expect(whatsNewMessage("0.3.1", 1)).toBe("Vimma 0.3.1 · :whatsnew shows what changed");
    expect(whatsNewMessage("0.3.1", 2)).toBe(
      "Vimma 0.3.1 · :whatsnew shows what changed in 2 releases",
    );
  });
});

describe("whatsNewPage", () => {
  const versions = (list: readonly Release[]) => list.map((r) => r.version);

  test("groups the releases after the seen version under one heading (decision 5)", () => {
    const page = whatsNewPage({ running: "0.3.1", seen: "0.2.8", releases: RELEASES });
    expect(page.since).toBe("0.2.8");
    expect(versions(page.unseen)).toEqual(["0.3.1", "0.3.0", "0.2.9"]);
    expect(versions(page.earlier)).toEqual(["0.2.8", "0.2.7"]);
    expect(page.notShown).toBe(0);
  });

  test("lists newest first whatever the bundle's order", () => {
    const page = whatsNewPage({
      running: "0.3.1",
      seen: "0.2.8",
      releases: [...RELEASES].reverse(),
    });
    expect(versions(page.unseen)).toEqual(["0.3.1", "0.3.0", "0.2.9"]);
    expect(versions(page.earlier)).toEqual(["0.2.8", "0.2.7"]);
  });

  test("keeps each release's own fields", () => {
    const releases = [{ ...rel("0.3.1", "a"), date: "2026-12-09", firefox: "162.0" }];
    const page = whatsNewPage({ running: "0.3.1", seen: "0.3.0", releases });
    expect(page.unseen[0]).toBe(releases[0]);
  });

  test("with nothing unseen, every release is listed without a heading", () => {
    for (const seen of ["0.3.1", "0.4.0"]) {
      const page = whatsNewPage({ running: "0.3.1", seen, releases: RELEASES });
      expect(page).toEqual({ since: null, unseen: [], earlier: RELEASES, notShown: 0 });
    }
  });

  test("a profile from before the feature opens on the running release alone (behaviour 10)", () => {
    for (const seen of ["", "garbage"]) {
      const page = whatsNewPage({ running: "0.3.0", seen, releases: RELEASES });
      expect(page.since).toBeNull();
      expect(versions(page.unseen)).toEqual(["0.3.0"]);
      expect(versions(page.earlier)).toEqual(["0.3.1", "0.2.9", "0.2.8", "0.2.7"]);
      expect(page.notShown).toBe(0);
    }
  });

  test("a running release the bundle lacks leaves the first group empty", () => {
    const page = whatsNewPage({ running: "0.3.2", seen: "", releases: RELEASES });
    expect(page.unseen).toEqual([]);
    expect(page.earlier).toEqual(RELEASES);
  });

  test("a seen version older than the oldest bundled one counts the releases not shown", () => {
    const page = whatsNewPage({ running: "0.3.1", seen: "0.2.1", releases: RELEASES });
    expect(page.since).toBe("0.2.1");
    expect(versions(page.unseen)).toEqual(["0.3.1", "0.3.0", "0.2.9", "0.2.8", "0.2.7"]);
    expect(page.earlier).toEqual([]);
    // 0.2.2 to 0.2.6
    expect(page.notShown).toBe(5);
  });

  test("the release just before the oldest bundled one leaves nothing out", () => {
    const page = whatsNewPage({ running: "0.3.1", seen: "0.2.6", releases: RELEASES });
    expect(page.notShown).toBe(0);
  });

  test("across a minor or major version the count of releases not shown is unknown", () => {
    // release-please bumps only the patch number, so a gap across 0.1 to 0.2 has no count
    expect(whatsNewPage({ running: "0.3.1", seen: "0.1.40", releases: RELEASES }).notShown).toBe(
      null,
    );
    const major = [rel("1.0.1"), rel("1.0.0")];
    expect(whatsNewPage({ running: "1.0.1", seen: "0.0.1", releases: major }).notShown).toBe(null);
    expect(
      whatsNewPage({ running: "0.3.1", seen: "0.1.1-nightly.1", releases: RELEASES }).notShown,
    ).toBe(null);
    // the message then names no count rather than one that is too low
    expect(start({ seen: "0.1.40" }).announce).toEqual({
      count: null,
      text: "Vimma 0.3.1 · :whatsnew shows what changed",
    });
    // nor when the oldest bundled release is a pre-release
    const pre = [rel("0.3.3", "a"), rel("0.3.2-rc.1")];
    expect(whatsNewPage({ running: "0.3.3", seen: "0.3.0", releases: pre }).notShown).toBe(null);
  });

  test("a release whose version cannot be compared is not listed", () => {
    const releases = [rel("Unreleased", "Not out yet"), ...RELEASES];
    expect(whatsNewPage({ running: "0.3.1", seen: "0.2.8", releases })).toEqual(
      whatsNewPage({ running: "0.3.1", seen: "0.2.8", releases: RELEASES }),
    );
    expect(whatsNewPage({ running: "0.3.1", seen: "0.3.1", releases }).earlier).toEqual(RELEASES);
  });

  test("from a pre-release, its own release is not shown either", () => {
    // 0.2.5 and 0.2.6 came after 0.2.5-nightly.1 and before the oldest bundled 0.2.7
    const page = whatsNewPage({ running: "0.3.1", seen: "0.2.5-nightly.1", releases: RELEASES });
    expect(page.notShown).toBe(2);
    expect(
      whatsNewPage({ running: "0.3.1", seen: "0.2.7-nightly.1", releases: RELEASES }).notShown,
    ).toBe(0);
  });

  test("a version bundled twice is listed and counted once", () => {
    const releases = [...RELEASES, rel("0.3.1", "Tabs can be pinned")];
    expect(whatsNewPage({ running: "0.3.1", seen: "0.2.8", releases })).toEqual(
      whatsNewPage({ running: "0.3.1", seen: "0.2.8", releases: RELEASES }),
    );
    expect(start({ releases }).announce?.count).toBe(4);
  });

  test("an empty bundle has nothing to count", () => {
    expect(whatsNewPage({ running: "0.3.1", seen: "0.2.1", releases: [] })).toEqual({
      since: "0.2.1",
      unseen: [],
      earlier: [],
      notShown: 0,
    });
  });
});

describe("messageMayShow", () => {
  test("waits in a private window and while the agent workspace is active (decisions 8, 14)", () => {
    expect(messageMayShow({ privateWindow: false, agentWorkspace: false })).toBe(true);
    expect(messageMayShow({ privateWindow: true, agentWorkspace: false })).toBe(false);
    expect(messageMayShow({ privateWindow: false, agentWorkspace: true })).toBe(false);
    expect(messageMayShow({ privateWindow: true, agentWorkspace: true })).toBe(false);
  });
});

describe("the page's lines (decision 7)", () => {
  test("plain text stays one text part, markup and all", () => {
    expect(lineParts("<script>alert(1)</script> & <b>x</b>")).toEqual([
      { kind: "text", text: "<script>alert(1)</script> & <b>x</b>" },
    ]);
  });

  test("bold, backticks and issue references become their own parts", () => {
    expect(lineParts("**tabs:** `gt` moves on, see #1234 and #56.")).toEqual([
      { kind: "bold", text: "tabs:" },
      { kind: "text", text: " " },
      { kind: "code", text: "gt" },
      { kind: "text", text: " moves on, see " },
      { kind: "issue", text: "#1234", number: 1234 },
      { kind: "text", text: " and " },
      { kind: "issue", text: "#56", number: 56 },
      { kind: "text", text: "." },
    ]);
  });

  test("an issue reference inside bold or code stays their text", () => {
    expect(lineParts("**fix #12:** `a#3`")).toEqual([
      { kind: "bold", text: "fix #12:" },
      { kind: "text", text: " " },
      { kind: "code", text: "a#3" },
    ]);
  });

  test("a # that is not a whole issue number is text", () => {
    expect(lineParts("C# and a#1 and #x and #0 and (#7)")).toEqual([
      { kind: "text", text: "C# and a#1 and #x and #0 and (" },
      { kind: "issue", text: "#7", number: 7 },
      { kind: "text", text: ")" },
    ]);
  });

  test("an unclosed marker is text", () => {
    expect(lineParts("**open and `open")).toEqual([{ kind: "text", text: "**open and `open" }]);
    expect(lineParts("")).toEqual([]);
  });
});

describe("the page's links (behaviour 5)", () => {
  test("an issue and a release go to the project's pages on GitHub", () => {
    expect(issueUrl(1234)).toBe("https://github.com/vimma-browser/vimma/issues/1234");
    expect(releaseUrl("0.1.31")).toBe(
      "https://github.com/vimma-browser/vimma/releases/tag/v0.1.31",
    );
    expect(releaseUrl("0.2.0-beta.1")).toBe(
      "https://github.com/vimma-browser/vimma/releases/tag/v0.2.0-beta.1",
    );
  });

  test("a version that is not one has no release link", () => {
    expect(releaseUrl("0.1.31/../../evil")).toBeNull();
    expect(releaseUrl("Unreleased")).toBeNull();
    expect(releaseUrl("")).toBeNull();
  });
});

describe(":whatsnew and whats_new (behaviour 4)", () => {
  test(":whatsnew runs app.whats_new", () => {
    expect(parseCommandLine(":whatsnew")).toEqual({
      kind: "run",
      command: "whatsnew",
      action: { id: "app.whats_new" },
    });
  });

  test("whats_new exists and has no default key", () => {
    expect(getAction("whats_new")?.id).toBe("app.whats_new");
    expect(compileKeymap().bindingsFor("whats_new")).toEqual([]);
  });

  test("while the feature is off, neither the command nor the action name exists", () => {
    const hidden = ["app.whats_new"];
    for (const line of ["whatsnew", "whats_new", "whatsn"]) {
      const r = parseCommandLine(line, { hidden });
      expect(r.kind, line).toBe("error");
    }
    const shown = completeCommandLine("whats", { hidden }).candidates.map((c) => c.value);
    expect(shown).not.toContain("whatsnew");
    expect(shown).not.toContain("whats_new");
  });
});
