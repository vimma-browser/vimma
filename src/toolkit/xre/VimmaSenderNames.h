/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Vimma's helpers for -[MacApplicationDelegate openURLs:], included by
// MacApplicationDelegate-mm.patch, which stays an include and two calls
// (ADR-003). Objective-C++ that needs Cocoa and Carbon imported first. It
// imports nothing itself because the patch includes it inside
// MacApplicationDelegate's @implementation, where the helpers were before.
// tools/package/test/mac-sender-names.test.ts compiles and tests them.

#ifndef VimmaSenderNames_h_
#define VimmaSenderNames_h_

// Vimma (app-routes, decision 11): a kAEGetURL sender's bundle identifier and,
// unless sandboxed, executable name, lower-cased, for [[routes]] app rules.
static NSString* VimmaToken(NSString* aName) {
  NSString* lower = aName.lowercaseString;
  return [lower rangeOfString:@"^[a-z0-9][a-z0-9._+-]{0,63}\\z" options:NSRegularExpressionSearch]
                 .length
             ? lower
             : nil;
}

static NSString* VimmaSenderNames(NSAppleEventDescriptor* aEvent) {
  if (aEvent.eventClass != kInternetEventClass || aEvent.eventID != kAEGetURL) return nil;
  pid_t pid = [aEvent attributeDescriptorForKeyword:keySenderPIDAttr].int32Value;
  if (pid <= 0 || pid == getpid()) return nil;
  NSRunningApplication* app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
  if (!app.bundleIdentifier) return nil;  // not an app bundle: no names
  BOOL boxed = [aEvent attributeDescriptorForKeyword:keySenderApplicationSandboxed].booleanValue;
  NSString* bundle = VimmaToken(app.bundleIdentifier);
  NSString* exe = boxed ? nil : VimmaToken(app.executableURL.lastPathComponent);
  return bundle && exe ? [@[ bundle, exe ] componentsJoinedByString:@","] : (bundle ?: exe);
}

// Vimma: a cold start's names go in VIMMA_FROM, never an inherited one, and
// only while every link of the start came from the same first event.
static void VimmaSetColdStartNames(NSString* aNames) {
  static bool sFirst = true;
  aNames && sFirst ? setenv("VIMMA_FROM", aNames.UTF8String, 1) : unsetenv("VIMMA_FROM");
  sFirst = false;
}

#endif  // VimmaSenderNames_h_
