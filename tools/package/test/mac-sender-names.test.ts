// The helpers MacApplicationDelegate-mm.patch includes from src/toolkit/xre/VimmaSenderNames.h
// (docs/specs/app-routes.md, decision 11), compiled against the macOS SDK and run: the token
// check, the sender of events that are not a running app's kAEGetURL, and VIMMA_FROM at a cold
// start. The routing itself needs a window server and Apple Events, which macos.yml's smoke
// covers (tools/e2e/macos-app-routes.ts). The compiled part is skipped where there is no clang
// with the macOS SDK.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const XRE = fileURLToPath(new URL("../../../src/toolkit/xre/", import.meta.url));
const PATCH = join(XRE, "MacApplicationDelegate-mm.patch");
const HEADER = join(XRE, "VimmaSenderNames.h");
const canBuild =
  process.platform === "darwin" &&
  spawnSync("xcrun", ["--show-sdk-path"], { stdio: "ignore" }).status === 0;

/** The lines a patch adds, without their `+`. */
function patchAdds(patch: string): string[] {
  return patch
    .split("\n")
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
    .map((l) => l.slice(1));
}

const HARNESS = String.raw`
#import <Cocoa/Cocoa.h>
#import <Carbon/Carbon.h>
#include <stdio.h>
#include <stdlib.h>
#include "VimmaSenderNames.h"
static void out(const char* key, NSString* v) {
  printf("%s=%s\n", key, v ? [[v stringByReplacingOccurrencesOfString:@"\n" withString:@"\\n"] UTF8String] : "(nil)");
}
static void env(const char* key) { const char* v = getenv("VIMMA_FROM"); printf("%s=%s\n", key, v ? v : "(unset)"); }
int main(int argc, char** argv) {
  @autoreleasepool {
    NSString* mode = [NSString stringWithUTF8String:argv[1]];
    if ([mode isEqualToString:@"token"]) {
      for (int i = 2; i < argc; i++) out(argv[i], VimmaToken([NSString stringWithUTF8String:argv[i]]));
      out("trailing-newline", VimmaToken(@"ghostty\n"));
      out("nil", VimmaToken(nil));
    } else if ([mode isEqualToString:@"sender"]) {
      NSAppleEventDescriptor* self_ = [NSAppleEventDescriptor descriptorWithProcessIdentifier:getpid()];
      out("nil-event", VimmaSenderNames(nil));
      out("unsent-geturl", VimmaSenderNames([NSAppleEventDescriptor appleEventWithEventClass:kInternetEventClass
          eventID:kAEGetURL targetDescriptor:self_ returnID:kAutoGenerateReturnID transactionID:kAnyTransactionID]));
      out("open-documents", VimmaSenderNames([NSAppleEventDescriptor appleEventWithEventClass:kCoreEventClass
          eventID:kAEOpenDocuments targetDescriptor:self_ returnID:kAutoGenerateReturnID transactionID:kAnyTransactionID]));
    } else {
      // cold: each later argument is one event's names ("-" for none), in order
      setenv("VIMMA_FROM", "inherited", 1);
      for (int i = 2; i < argc; i++) {
        VimmaSetColdStartNames(strcmp(argv[i], "-") ? [NSString stringWithUTF8String:argv[i]] : nil);
      }
      env("after");
    }
  }
  return 0;
}
`;

let dir = "";
let bin = "";

/** The harness's `key=value` lines for one run. */
function run(...args: string[]): Record<string, string> {
  const r = spawnSync(bin, args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`harness failed: ${r.stderr}`);
  return Object.fromEntries(
    r.stdout
      .trim()
      .split("\n")
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
}

describe("MacApplicationDelegate-mm.patch", () => {
  // The patch stays an include and two calls; the helpers are Vimma's own file (ADR-003).
  it("includes VimmaSenderNames.h and defines no function of its own", () => {
    const adds = patchAdds(readFileSync(PATCH, "utf8"));
    expect(adds).toContain('#include "VimmaSenderNames.h"');
    // At file scope only the include, its comment and blank lines: no function or method.
    expect(adds.filter((l) => /^\S/.test(l) && !/^(\/\/ |#include )/.test(l))).toEqual([]);
    expect(adds.join("\n")).toContain("VimmaSenderNames(");
    expect(adds.join("\n")).toContain("VimmaSetColdStartNames(");
  });

  it("finds the three helpers in the header", () => {
    const header = readFileSync(HEADER, "utf8");
    expect(header).toMatch(/^static NSString\* VimmaToken\(NSString\* aName\) \{$/m);
    expect(header).toMatch(
      /^static NSString\* VimmaSenderNames\(NSAppleEventDescriptor\* aEvent\) \{$/m,
    );
    expect(header).toMatch(/^static void VimmaSetColdStartNames\(NSString\* aNames\) \{$/m);
  });
});

describe.skipIf(!canBuild)("VimmaSenderNames.h, compiled", () => {
  // Objective-C++ against Cocoa, the file's one slow step: the file took 2.5 s on one macOS
  // runner and 5 s on a loaded one, half of a hook's 10 s default (#1873).
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "vimma-sender-names-"));
    writeFileSync(join(dir, "harness.mm"), HARNESS);
    bin = join(dir, "harness");
    // Without ARC, as Firefox builds its Objective-C.
    const cc = spawnSync(
      "xcrun",
      ["clang++", "-std=c++17", "-fno-objc-arc", "-Wall", "-Werror", "-Wno-unused-function"]
        .concat(["-framework", "Cocoa", "-framework", "Carbon"])
        .concat(["-I", XRE, join(dir, "harness.mm"), "-o", bin]),
      { encoding: "utf8" },
    );
    if (cc.status !== 0) throw new Error(`VimmaSenderNames.h does not compile:\n${cc.stderr}`);
  }, 60_000);
  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("keeps a lower-cased app token of 1 to 64 characters and nothing else", () => {
    const max = "a".repeat(64);
    const r = run("token", "Ghostty", "com.microsoft.teams2", max, `${max}a`, "", "-x", "a b");
    expect(r.Ghostty).toBe("ghostty");
    expect(r["com.microsoft.teams2"]).toBe("com.microsoft.teams2");
    expect(r[max]).toBe(max);
    expect(r[`${max}a`]).toBe("(nil)");
    expect(r[""]).toBe("(nil)");
    expect(r["-x"]).toBe("(nil)");
    expect(r["a b"]).toBe("(nil)");
    expect(r.nil).toBe("(nil)");
  });

  it("refuses a name with a trailing newline", () => {
    expect(run("token")["trailing-newline"]).toBe("(nil)");
  });

  it("names nothing for no event, an event with no sender, or one that is not kAEGetURL", () => {
    expect(run("sender")).toEqual({
      "nil-event": "(nil)",
      "unsent-geturl": "(nil)",
      "open-documents": "(nil)",
    });
  });

  it("at a cold start, the first event's names replace an inherited VIMMA_FROM", () => {
    expect(run("cold", "com.mitchellh.ghostty,ghostty").after).toBe(
      "com.mitchellh.ghostty,ghostty",
    );
  });

  it("at a cold start, an event with no names unsets VIMMA_FROM", () => {
    expect(run("cold", "-").after).toBe("(unset)");
  });

  it("at a cold start, a second event leaves VIMMA_FROM unset, whatever it names", () => {
    expect(run("cold", "-", "com.mitchellh.ghostty,ghostty").after).toBe("(unset)");
    expect(run("cold", "slack", "com.mitchellh.ghostty,ghostty").after).toBe("(unset)");
  });
});
