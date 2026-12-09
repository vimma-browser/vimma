/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/m6a-updater.md, Behaviour 2; #2232. On Linux Firefox's update lock is a file
// in the install folder, so a folder the user cannot write fails the lock as another instance
// holding it does. AppUpdater-sys-mjs.patch asks VimmaUpdates.updaterBlock which it is, and shows
// the manual-update message (aboutDialog-ftl.patch) for a folder the user cannot write. The test
// install folder is writable, so these tasks give VimmaUpdates and AppUpdater a stand-in update
// service; a build without an updater (MOZ_UPDATER) has no AppUpdater check to drive.

"use strict";

/* global Localization -- a chrome-window global (DOM Localization) */

const { VimmaUpdates } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/updates/VimmaUpdates.sys.mjs",
);
const { AppUpdater } = ChromeUtils.importESModule("resource://gre/modules/AppUpdater.sys.mjs");
const { AppConstants } = ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs");

/**
 * A stand-in for nsIApplicationUpdateService with the two getters updaterBlock reads; `reads`
 * lists the ones read, in order.
 * @param {{ otherInstance: boolean, writable: boolean }} state
 */
function fakeService({ otherInstance, writable }) {
  /** @type {string[]} */
  const reads = [];
  const aus = {
    disabled: false,
    currentState: Ci.nsIApplicationUpdateService.STATE_IDLE,
    getStateName: () => "STATE_IDLE",
    get isOtherInstanceHandlingUpdates() {
      reads.push("isOtherInstanceHandlingUpdates");
      return otherInstance;
    },
    get canUsuallyApplyUpdates() {
      reads.push("canUsuallyApplyUpdates");
      return writable;
    },
  };
  return { aus: /** @type {nsIApplicationUpdateService} */ (/** @type {unknown} */ (aus)), reads };
}

add_task(function an_unwritable_install_folder_is_not_another_instance() {
  const { aus } = fakeService({ otherInstance: true, writable: false });
  Assert.equal(VimmaUpdates.updaterBlock(aus), "unwritable", "the folder, not another instance");
});

add_task(function a_lock_held_in_a_writable_folder_is_another_instance() {
  const { aus } = fakeService({ otherInstance: true, writable: true });
  Assert.equal(VimmaUpdates.updaterBlock(aus), "other-instance", "a real concurrent update");
});

add_task(function a_free_lock_blocks_nothing_and_tests_no_write() {
  const { aus, reads } = fakeService({ otherInstance: false, writable: false });
  Assert.equal(VimmaUpdates.updaterBlock(aus), null, "Firefox's own check goes on");
  Assert.deepEqual(
    reads,
    ["isOtherInstanceHandlingUpdates"],
    "no write test while the lock is free",
  );
});

add_task(async function the_manual_update_message_says_the_folder_is_not_writable() {
  const l10n = new Localization(["branding/brand.ftl", "browser/aboutDialog.ftl"], true);
  const displayUrl = "github.com/vimma-browser/vimma";
  for (const id of ["aboutdialog-update-manual-with-link", "settings-update-manual-with-link"]) {
    const text = l10n.formatMessagesSync([{ id, args: { displayUrl } }])[0]?.value ?? "";
    info(`${id}: ${text}`);
    Assert.stringContains(text, "cannot update itself", `${id} says the update cannot run`);
    Assert.stringContains(text, "not writable by your user", `${id} says why`);
    Assert.stringContains(text, "folder’s owner", `${id} says how to update instead`);
  }
});

/**
 * The status AppUpdater.check settles on, with `aus` as its update service. Both states return
 * before any update check, so no request is made.
 * @param {nsIApplicationUpdateService} aus
 */
async function appUpdaterStatus(aus) {
  const updater = new AppUpdater();
  Object.defineProperty(updater, "aus", { value: aus });
  /** @type {number[]} */
  const seen = [];
  updater.addListener((/** @type {number} */ status) => seen.push(status));
  await updater.check();
  updater.stop();
  return seen.at(-1);
}

add_task(async function about_and_settings_report_an_unwritable_folder() {
  if (!AppConstants.MOZ_UPDATER) {
    Assert.ok(true, "a build without an updater has no AppUpdater check");
    return;
  }
  const { aus } = fakeService({ otherInstance: true, writable: false });
  Assert.equal(
    await appUpdaterStatus(aus),
    AppUpdater.STATUS.MANUAL_UPDATE,
    "the manual-update message, not another instance",
  );
});

add_task(async function about_and_settings_still_report_another_instance() {
  if (!AppConstants.MOZ_UPDATER) {
    Assert.ok(true, "a build without an updater has no AppUpdater check");
    return;
  }
  const { aus } = fakeService({ otherInstance: true, writable: true });
  Assert.equal(
    await appUpdaterStatus(aus),
    AppUpdater.STATUS.OTHER_INSTANCE_HANDLING_UPDATES,
    "a real concurrent update",
  );
});
