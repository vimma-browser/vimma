/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/m6a-updater.md §3 and decision 19. An AppImage install replaces its own file
// after a verified manifest offers a newer build: the new AppImage is downloaded next to it from
// a local release host (file_vimma_update_appimage.sjs), checked against the signed size and
// SHA-512, made executable and renamed over `$APPIMAGE`. The manifest is signed with a test key
// generated here, honoured only because the test runs in automation (vimma.update.testKeys).

"use strict";

/* global waitUntil -- from head.js */

const { VimmaUpdates } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/updates/VimmaUpdates.sys.mjs",
);
const { UpdateUi } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/update-ui.mjs",
);
const { Restart } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/restart.mjs");
const { base64Encode, signatureComment, signedBytes, spkiKeyId } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/updates.mjs",
);
const { UpdateUtils } = ChromeUtils.importESModule("resource://gre/modules/UpdateUtils.sys.mjs");

const ROOT = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const HOST = `${ROOT}file_vimma_update_manifest.sjs`;
const FILES = `${ROOT}file_vimma_update_appimage.sjs`;
const ALG = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-384" };
const TARGET = `${Services.appinfo.OS}_${UpdateUtils.ABI}`;
const CHANNEL = UpdateUtils.UpdateChannel;
const OLD = "#!/bin/sh\n# the running AppImage, version 0.1.0\n";
const NEW = "#!/bin/sh\n# the new AppImage, version 9.9.9\n".repeat(64);

const dir = PathUtils.join(PathUtils.tempDir, `vimma-appimage-${Date.now()}`);
const appImage = PathUtils.join(dir, "vimma-0.1.0-x86_64.AppImage");
const part = PathUtils.join(dir, ".vimma-update-20991231000000.AppImage.part");

/** The part files in the AppImage's directory. */
async function partFiles() {
  return (await IOUtils.getChildren(dir))
    .map((p) => PathUtils.filename(p))
    .filter((n) => n.startsWith(".vimma-update-"));
}

/** A signing key. */
type TestKey = { pair: CryptoKeyPair; spki: string; id: string };
let key: TestKey;
let serial = Number(
  new Date(Date.now() + 6 * 3600 * 1000).toISOString().replace(/\D/g, "").slice(0, 14),
);

async function sha512(text: string) {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-512", new TextEncoder().encode(text)),
  );
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A signed manifest offering 9.9.9 whose `<vimmaAppImage>` describes `file`.
 */
async function manifest({
  file = NEW,
  size,
  url = `${FILES}?file`,
  urgency = "normal",
}: { file?: string; size?: number; url?: string; urgency?: string } = {}) {
  const body =
    '<?xml version="1.0"?>\n' +
    `<updates vimmaChannel="${CHANNEL}" vimmaTarget="${TARGET}" vimmaSerial="${++serial}">\n` +
    '  <update type="minor" appVersion="999.0" buildID="20991231000000" displayVersion="9.9.9"' +
    ` detailsURL="https://github.com/vimma-browser/vimma/releases/tag/v9.9.9" vimmaUrgency="${urgency}">\n` +
    `    <vimmaAppImage size="${size ?? file.length}" hashFunction="sha512"` +
    ` hashValue="${await sha512(file)}" URL="${url}"/>\n` +
    "  </update>\n</updates>\n";
  const sig = new Uint8Array(await crypto.subtle.sign(ALG, key.pair.privateKey, signedBytes(body)));
  return body + signatureComment([{ key: key.id, sig: base64Encode(sig) }]);
}

/** The manifest and the AppImage the hosts serve next. */
async function serve(manifestText: string, file = NEW) {
  await fetch(`${HOST}?set`, { method: "POST", body: manifestText });
  await fetch(`${FILES}?set`, { method: "POST", body: file });
}

async function downloads(): Promise<{ query: string; cookie: boolean; referer: boolean }[]> {
  return (await fetch(`${FILES}?log`)).json();
}

/** A fresh running AppImage, the hosts' logs cleared, and no result from an earlier task. */
async function freshInstall(type = "appimage") {
  await fetch(`${HOST}?reset`);
  await fetch(`${FILES}?reset`);
  await IOUtils.writeUTF8(appImage, OLD);
  await IOUtils.setPermissions(appImage, 0o644);
  await SpecialPowers.pushPrefEnv({ set: [["vimma.update.installType", type]] });
  VimmaUpdates._reset();
  Services.prefs.clearUserPref("vimma.update.announced");
  UpdateUi._reset();
}

/** `:update`'s check, and the AppImage replacement it starts, to the end. */
async function checkAndReplace() {
  const r = await VimmaUpdates.check();
  await VimmaUpdates._replacing();
  return r;
}

/** The manifest requests so far. */
async function checks(): Promise<unknown[]> {
  return (await fetch(`${HOST}?log`)).json();
}

/**
 * A new session after this one saved `saved`: nothing verified or tried in this process, and the
 * saved result's last check `ago` ms back.
 */
function restartWith(saved: string, ago: number) {
  const last = JSON.parse(saved);
  last.checkedAt = Date.now() - ago;
  last.okAt = last.checkedAt;
  VimmaUpdates._reset();
  Services.prefs.setStringPref("vimma.update.last", JSON.stringify(last));
  VimmaUpdates._load();
}

/** The same session, its last check `ago` ms back, as the hourly timer finds it later. */
function laterBy(ago: number) {
  const last = JSON.parse(Services.prefs.getStringPref("vimma.update.last"));
  last.checkedAt = Date.now() - ago;
  last.okAt = last.checkedAt;
  Services.prefs.setStringPref("vimma.update.last", JSON.stringify(last));
  VimmaUpdates._load();
}

/** The status bar's update segment, or null when it shows none. */
function segment() {
  return document.querySelector('#vimma-statusbar [data-segment="update"]') as HTMLElement | null;
}

add_task(async function setup() {
  const pair = await crypto.subtle.generateKey(
    { ...ALG, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ["sign", "verify"],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  key = { pair, spki: base64Encode(der), id: await spkiKeyId(crypto.subtle, der) };
  await IOUtils.makeDirectory(dir);
  const previous = Services.env.get("APPIMAGE");
  Services.env.set("APPIMAGE", appImage);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.update.url", `${HOST}?target=%BUILD_TARGET%&channel=%CHANNEL%`],
      ["vimma.update.testKeys", JSON.stringify([{ id: key.id, slot: "primary", spki: key.spki }])],
      ["vimma.update.enabled", true],
    ],
  });
  // A cookie the release host would see on any download that is not anonymous.
  Services.cookies.add(
    "example.com",
    "/",
    "vimma-update-test",
    "1",
    false,
    false,
    true,
    Date.now() + 3600000,
    {},
    Ci.nsICookie.SAMESITE_UNSET,
    Ci.nsICookie.SCHEME_HTTPS,
  );
  registerCleanupFunction(async () => {
    Services.env.set("APPIMAGE", previous);
    Services.cookies.removeAll();
    VimmaUpdates._reset();
    Services.prefs.clearUserPref("vimma.update.serial");
    Services.prefs.clearUserPref("vimma.update.last");
    Services.prefs.clearUserPref("vimma.update.announced");
    await IOUtils.setPermissions(dir, 0o755).catch(() => {});
    await IOUtils.remove(dir, { recursive: true });
  });
});

add_task(async function a_newer_appimage_replaces_the_file() {
  await freshInstall();
  await serve(await manifest({ url: `${FILES}?redirect` }));
  const r = await checkAndReplace();
  Assert.equal(r.outcome, "offer", r.reason ?? "");
  Assert.equal(await IOUtils.readUTF8(appImage), NEW, "the file is the new AppImage");
  Assert.equal((await IOUtils.stat(appImage)).permissions & 0o777, 0o755, "mode 0755");
  Assert.deepEqual(await partFiles(), [], "no part file is left behind");
  Assert.equal(VimmaUpdates.status().stage, "staged");
  await waitUntil(() => segment()?.textContent === "⇡ 9.9.9 on restart", "the status bar says so");
  Assert.equal((segment() as HTMLElement).style.color, "var(--vimma-fg-dim)");
  const log = await downloads();
  Assert.deepEqual(
    log.map((l) => l.query),
    ["redirect", "file"],
    "GitHub's redirect to its asset host is followed",
  );
  Assert.ok(
    log.every((l) => !l.cookie && !l.referer),
    "the download sends no cookie and no referrer (decision 1)",
  );
});

add_task(async function a_replaced_security_update_asks_to_restart() {
  await freshInstall();
  await serve(await manifest({ urgency: "security" }));
  let restarts = 0;
  const startup = {
    quit() {
      restarts++;
    },
    restartInSafeMode() {},
    get attemptingQuit() {
      return false;
    },
  };
  Restart._reset();
  Restart._setStartup(startup, () => {});
  /** The update question, or null while there is none. */
  const line = () => document.getElementById("vimma-update-prompt") as HTMLElement | null;
  const lineShown = () => !!line() && !(line() as HTMLElement).hidden;
  const lineText = () => line()?.querySelector(".vimma-agent-prompt-text")?.textContent ?? "";
  const armed = () => !!line()?.querySelector(".vimma-agent-prompt-hint:not([hidden])");
  try {
    await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
      browser.focus();
      await checkAndReplace();
      await waitUntil(
        () => segment()?.textContent === "⇡ 9.9.9 security: :restart",
        "a security update in the error colour, naming :restart",
      );
      Assert.equal((segment() as HTMLElement).style.color, "var(--vimma-text-error)");
      UpdateUi._sync();
      await waitUntil(
        () => Services.prefs.getStringPref("vimma.update.announced", "") === "9.9.9",
        "the one-time message was shown",
      );
      // Announced once the file is replaced, never earlier with a command to run.
      Assert.equal(
        (document.getElementById("vimma-notice") as HTMLElement).textContent,
        "Vimma 9.9.9 fixes security issues · restart Vimma to use it",
      );
      // The question is the restart, not the update command: the AppImage has none left to run.
      await waitUntil(lineShown, "the restart question shows once no key came for a moment");
      Assert.equal(
        lineText(),
        "Security update 9.9.9 is ready. Restart now? Tabs come back. (y/N)",
      );
      Assert.equal(document.activeElement, browser, "the question takes no focus");
      await waitUntil(armed, "armed after the delay");
      EventUtils.synthesizeKey("n");
      await waitUntil(() => !lineShown(), "n closes it");
      Assert.equal(restarts, 0, "n restarts nothing");
      await new Promise((resolve) => setTimeout(resolve, 2000));
      UpdateUi._sync();
      Assert.ok(!UpdateUi.isOpen(window), "not asked again in this session, for a day");

      // A day later in the same session: asked again, and y restarts.
      UpdateUi._answeredAgo("9.9.9", 24 * 3600 * 1000);
      UpdateUi._sync();
      await waitUntil(lineShown, "asked again after 24 hours");
      await waitUntil(armed, "armed");
      EventUtils.synthesizeKey("y");
      await waitUntil(() => restarts === 1, "y restarts");
      Assert.ok(!lineShown(), "answered");
      await waitUntil(
        () =>
          (document.getElementById("vimma-notice") as HTMLElement).textContent ===
          "restart cancelled",
        "the fake refused the quit, and Vimma says so",
      );
    });
  } finally {
    Restart._reset();
    Restart._setStartup(null);
    UpdateUi._reset();
  }
});

add_task(async function the_restart_question_says_what_a_restart_loses() {
  await freshInstall();
  await serve(await manifest({ urgency: "security" }));
  let restarts = 0;
  Restart._reset();
  Restart._setStartup(
    {
      quit() {
        restarts++;
      },
      restartInSafeMode() {},
      get attemptingQuit() {
        return false;
      },
    },
    () => {},
  );
  /** The update question, or null while there is none. */
  const line = () => document.getElementById("vimma-update-prompt") as HTMLElement | null;
  const lineShown = () => !!line() && !(line() as HTMLElement).hidden;
  const lineText = () => line()?.querySelector(".vimma-agent-prompt-text")?.textContent ?? "";
  const armed = () => !!line()?.querySelector(".vimma-agent-prompt-hint:not([hidden])");
  const yN = () => document.getElementById("vimma-rename");
  const yNText = () => yN()?.querySelector(".vimma-cmdline-prompt")?.textContent.trim() ?? "";
  try {
    // History cleared on close: an AppImage's restart is a quit, which purges the session.
    await SpecialPowers.pushPrefEnv({ set: [["privacy.sanitize.sanitizeOnShutdown", true]] });
    await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
      browser.focus();
      await checkAndReplace();
      UpdateUi._sync();
      await waitUntil(lineShown, "the restart question shows");
      Assert.equal(
        lineText(),
        "Security update 9.9.9 is ready. Restart now? Tabs will not come back. (y/N)",
      );
      await waitUntil(armed, "armed");
      EventUtils.synthesizeKey("n");
      await waitUntil(() => !lineShown(), "n closes it");
    });
    await SpecialPowers.popPrefEnv();

    // A private tab opened while the line is open: y asks about it before anything restarts.
    UpdateUi._reset();
    await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
      browser.focus();
      UpdateUi._sync();
      await waitUntil(lineShown, "asked again in a new session");
      Assert.equal(
        lineText(),
        "Security update 9.9.9 is ready. Restart now? Tabs come back. (y/N)",
      );
      const priv2 = await BrowserTestUtils.openNewBrowserWindow({ private: true });
      await SimpleTest.promiseFocus(window);
      browser.focus();
      try {
        UpdateUi._sync();
        await waitUntil(lineShown, "the line is back once the window is in front");
        await waitUntil(armed, "armed");
        EventUtils.synthesizeKey("y");
        await waitUntil(() => yN()?.hidden === false, "the y/N about the private tab");
        Assert.equal(yNText(), "Restart Vimma? 1 private tab will close. (y/N)");
        Assert.equal(restarts, 0, "nothing restarts before that answer");
        EventUtils.synthesizeKey("n");
        await waitUntil(() => yN()?.hidden !== false, "n closes it");
        Assert.equal(restarts, 0, "n keeps the private tab");
      } finally {
        await BrowserTestUtils.closeWindow(priv2);
      }
    });
  } finally {
    Restart._reset();
    Restart._setStartup(null);
    UpdateUi._reset();
  }
});

add_task(async function an_ordinary_replaced_update_asks_nothing() {
  await freshInstall();
  await serve(await manifest());
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    browser.focus();
    await checkAndReplace();
    await waitUntil(
      () => segment()?.textContent === "⇡ 9.9.9 on restart",
      "the status bar says so",
    );
    await new Promise((resolve) => setTimeout(resolve, 2000));
    UpdateUi._sync();
    Assert.ok(!UpdateUi.isOpen(window), "only a security update asks to restart");
  });
});

add_task(async function update_command_says_restart_once_replaced() {
  await freshInstall();
  await serve(await manifest());
  await checkAndReplace();
  const info = (await VimmaUpdates.describe()) as AppImageOffer;
  Assert.equal(info.appImage.stage, "staged");
  Assert.equal(info.offer.steps.commands.length, 0, "nothing left to run");
  Assert.ok(info.offer.steps.text.includes("Restart Vimma"), info.offer.steps.text);
  await BrowserTestUtils.withNewTab("about:vimma#updates", async (browser) => {
    await waitUntil(
      () => browser.contentDocument?.documentElement?.dataset.ready === "true",
      "rendered",
    );
    // about:vimma loads in the parent process, so its browser has the document.
    const row = (browser.contentDocument as Document).getElementById("update-appimage") as Element;
    Assert.equal(row.textContent, "replaced: restart Vimma to run the new version");
  });
});

add_task(async function a_wrong_hash_leaves_the_file_alone() {
  await freshInstall();
  // The signed hash is of NEW; the host serves a file of the same size with other bytes.
  await serve(await manifest(), NEW.replace("9.9.9", "6.6.6"));
  const r = await checkAndReplace();
  Assert.equal(r.outcome, "offer");
  Assert.equal(await IOUtils.readUTF8(appImage), OLD, "the AppImage is unchanged");
  Assert.equal((await IOUtils.stat(appImage)).permissions & 0o777, 0o644);
  Assert.deepEqual(await partFiles(), [], "the part file is removed");
  const status = VimmaUpdates.status();
  Assert.equal(status.stage, "none");
  const info = (await VimmaUpdates.describe()) as AppImageRefusal;
  Assert.equal(info.appImage.reason, "the AppImage's SHA-512 does not match the signed manifest");
  Assert.ok(info.offer.steps.commands[0].includes("sha512sum -c"), "the steps to do it by hand");
  await waitUntil(() => segment()?.textContent === "⇡ 9.9.9 available", "an offer, not staged");
});

add_task(async function a_larger_download_than_signed_is_refused() {
  await freshInstall();
  await serve(await manifest({ file: NEW, size: NEW.length - 1 }), NEW);
  await checkAndReplace();
  Assert.equal(await IOUtils.readUTF8(appImage), OLD, "the AppImage is unchanged");
  Assert.deepEqual(await partFiles(), [], "the part file is removed");
  const info = (await VimmaUpdates.describe()) as AppImageRefusal;
  Assert.ok(/signed manifest says/.test(info.appImage.reason), info.appImage.reason);
});

add_task(async function an_unwritable_directory_falls_back_to_the_steps() {
  await freshInstall();
  await serve(await manifest());
  await IOUtils.setPermissions(dir, 0o555);
  try {
    await checkAndReplace();
  } finally {
    await IOUtils.setPermissions(dir, 0o755);
  }
  Assert.equal(await IOUtils.readUTF8(appImage), OLD, "the AppImage is unchanged");
  Assert.deepEqual(await downloads(), [], "nothing was downloaded");
  const info = (await VimmaUpdates.describe()) as AppImageRefusal;
  Assert.ok(
    info.appImage.reason.startsWith("cannot write next to the AppImage"),
    info.appImage.reason,
  );
  Assert.ok(info.offer.steps.commands[0].includes(" && mv "), "the AppImage's manual steps");
});

add_task(async function a_file_already_replaced_is_not_downloaded_again() {
  await freshInstall();
  await IOUtils.writeUTF8(appImage, NEW);
  await serve(await manifest());
  await checkAndReplace();
  Assert.equal(VimmaUpdates.status().stage, "staged");
  Assert.deepEqual(await downloads(), [], "no download");
});

add_task(async function another_install_type_never_touches_appimage() {
  // A tarball Vimma started from another AppImage inherits $APPIMAGE (decision 34).
  await freshInstall("tarball");
  await serve(await manifest());
  await checkAndReplace();
  Assert.equal(await IOUtils.readUTF8(appImage), OLD, "the file $APPIMAGE names is unchanged");
  Assert.deepEqual(await downloads(), [], "no download");
  Assert.equal(VimmaUpdates.status().stage, "none");
});

add_task(async function checks_off_never_downloads() {
  await freshInstall();
  await serve(await manifest());
  await checkAndReplace();
  Assert.equal(VimmaUpdates.status().stage, "staged");
  // A new offer arrives while checks are off: nothing is fetched or replaced.
  await freshInstall();
  await SpecialPowers.pushPrefEnv({ set: [["vimma.update.enabled", false]] });
  await serve(await manifest());
  await checkAndReplace();
  Assert.equal(await IOUtils.readUTF8(appImage), OLD);
  Assert.deepEqual(await downloads(), [], "no download");
  await SpecialPowers.popPrefEnv();
});

add_task(async function a_saved_offer_is_installed_only_after_a_check() {
  await freshInstall();
  await serve(await manifest());
  await checkAndReplace();
  const saved = Services.prefs.getStringPref("vimma.update.last");
  // Anyone can edit the saved result: a new session restores it, but installs nothing from it.
  await freshInstall();
  Services.prefs.setStringPref("vimma.update.last", saved);
  await fetch(`${FILES}?reset`);
  VimmaUpdates._load();
  await VimmaUpdates._startupCheck();
  await VimmaUpdates._replacing();
  Assert.equal(await IOUtils.readUTF8(appImage), OLD, "the AppImage is unchanged");
  Assert.deepEqual(await downloads(), [], "no download");
  Assert.equal(VimmaUpdates.status().stage, "none");
  Services.prefs.clearUserPref("vimma.update.last");
});

add_task(async function another_downloads_part_file_neither_blocks_nor_is_removed() {
  await freshInstall();
  // A second Vimma running the same AppImage, mid-download.
  await IOUtils.writeUTF8(part, "another process's download");
  await serve(await manifest());
  await checkAndReplace();
  Assert.equal(await IOUtils.readUTF8(appImage), NEW, "replaced all the same");
  Assert.equal(await IOUtils.readUTF8(part), "another process's download", "left alone");
  await IOUtils.remove(part);
});

add_task(async function a_symlinked_appimage_is_not_replaced() {
  await freshInstall();
  const link = PathUtils.join(dir, "Vimma.AppImage");
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(link);
  await IOUtils.remove(link).catch(() => {});
  // nsIFile has no symlink creation; a relative link through the shell would need a process.
  const ln = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  ln.initWithPath("/bin/ln"); // macOS has no /usr/bin/ln; Linux has both
  const proc = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
  proc.init(ln);
  proc.run(true, ["-s", appImage, link], 3);
  Services.env.set("APPIMAGE", link);
  try {
    await serve(await manifest());
    await checkAndReplace();
  } finally {
    Services.env.set("APPIMAGE", appImage);
  }
  Assert.ok(file.isSymlink(), "the link is still a link");
  Assert.equal(await IOUtils.readUTF8(appImage), OLD, "the file it names is unchanged");
  const info = (await VimmaUpdates.describe()) as AppImageRefusal;
  Assert.equal(info.appImage.reason, "cannot read $APPIMAGE: $APPIMAGE is a symbolic link");
  await IOUtils.remove(link);
});

add_task(async function an_interrupted_download_is_tried_again_at_the_next_start() {
  await freshInstall();
  await serve(await manifest());
  // The first session's download ended early (Vimma quit, the machine slept)...
  await fetch(`${FILES}?fail`);
  await checkAndReplace();
  Assert.equal(await IOUtils.readUTF8(appImage), OLD);
  const saved = Services.prefs.getStringPref("vimma.update.last");
  // ... and a run killed mid-download left its part file, untouched for ten minutes.
  const leftover = PathUtils.join(dir, ".vimma-update-20991231000000.AppImage-3.part");
  await IOUtils.writeUTF8(leftover, "a killed run's download");
  await IOUtils.setModificationTime(leftover, Date.now() - 10 * 60_000);
  // The next start, 20 minutes after that check: the manifest is verified again, then the file
  // is downloaded, without waiting 12 hours for the next check.
  restartWith(saved, 20 * 60_000);
  const before = (await checks()).length;
  await VimmaUpdates._startupCheck();
  await VimmaUpdates._replacing();
  Assert.equal((await checks()).length, before + 1, "the signed manifest is fetched again first");
  Assert.equal(await IOUtils.readUTF8(appImage), NEW, "the file is the new AppImage");
  Assert.equal(VimmaUpdates.status().stage, "staged");
  Assert.deepEqual(await partFiles(), [], "the killed run's part file is removed");
  Services.prefs.clearUserPref("vimma.update.last");
  Assert.ok(!Services.prefs.prefHasUserValue("vimma.update.appImageTries"), "no failures kept");
});

add_task(async function a_start_soon_after_a_check_retries_once_ten_minutes_have_passed() {
  await freshInstall();
  await serve(await manifest());
  await fetch(`${FILES}?fail`);
  await checkAndReplace();
  const saved = Services.prefs.getStringPref("vimma.update.last");
  restartWith(saved, 60_000);
  const before = (await checks()).length;
  await VimmaUpdates._startupCheck();
  await VimmaUpdates._replacing();
  Assert.equal((await checks()).length, before, "no request within 10 minutes of the last");
  Assert.equal(await IOUtils.readUTF8(appImage), OLD, "nothing downloaded yet");
  const at = VimmaUpdates._retryAt as number;
  const due = JSON.parse(Services.prefs.getStringPref("vimma.update.last")).checkedAt + 600_000;
  Assert.equal(at, due, "the retry is timed for 10 minutes after the last check");
  VimmaUpdates._reset();
  Assert.equal(VimmaUpdates._retryAt, null, "and forgotten with the session");
});

add_task(async function a_saved_offer_downloads_nothing_while_the_host_is_unreachable() {
  await freshInstall();
  await serve(await manifest());
  await fetch(`${FILES}?fail`);
  await checkAndReplace();
  const saved = Services.prefs.getStringPref("vimma.update.last");
  // The host answers 404 now: the saved offer, which anyone can edit, stays unverified.
  await fetch(`${HOST}?reset`);
  await fetch(`${FILES}?reset`);
  restartWith(saved, 20 * 60_000);
  await VimmaUpdates._startupCheck();
  await VimmaUpdates._replacing();
  Assert.equal((await checks()).length, 1, "a check was attempted");
  Assert.deepEqual(await downloads(), [], "no download without a verified manifest");
  Assert.equal(await IOUtils.readUTF8(appImage), OLD);
  Services.prefs.clearUserPref("vimma.update.last");
});

add_task(async function a_failed_download_is_tried_again_on_the_hourly_tick() {
  await freshInstall();
  await serve(await manifest());
  await fetch(`${FILES}?fail`);
  await checkAndReplace();
  const info = (await VimmaUpdates.describe()) as AppImageRefusal;
  Assert.equal(info.appImage.reason, "the download host answered 503");
  // The timer at once: within 10 minutes of the check, nothing.
  const before = (await checks()).length;
  await VimmaUpdates._startupCheck();
  await VimmaUpdates._replacing();
  Assert.equal((await checks()).length, before, "no request within 10 minutes");
  Assert.equal(await IOUtils.readUTF8(appImage), OLD);
  // The timer an hour later: the manifest again, then the download.
  laterBy(60 * 60_000);
  await VimmaUpdates._startupCheck();
  await VimmaUpdates._replacing();
  Assert.equal((await checks()).length, before + 1, "the signed manifest is fetched again first");
  Assert.equal(await IOUtils.readUTF8(appImage), NEW, "replaced on the retry");
  Assert.equal(VimmaUpdates.status().stage, "staged");
});

add_task(async function a_wrong_hash_is_not_downloaded_again_every_hour() {
  await freshInstall();
  await serve(await manifest(), NEW.replace("9.9.9", "6.6.6"));
  await checkAndReplace();
  Assert.equal((await downloads()).length, 1);
  const before = (await checks()).length;
  laterBy(60 * 60_000);
  await VimmaUpdates._startupCheck();
  await VimmaUpdates._replacing();
  Assert.equal((await checks()).length, before, "no extra check before the interval");
  Assert.equal((await downloads()).length, 1, "no second download of a file that was refused");
});

add_task(async function a_refused_download_is_not_retried_at_every_start() {
  await freshInstall();
  await serve(await manifest(), NEW.replace("9.9.9", "6.6.6"));
  await checkAndReplace();
  const saved = Services.prefs.getStringPref("vimma.update.last");
  const tries = Services.prefs.getStringPref("vimma.update.appImageTries");
  restartWith(saved, 20 * 60_000);
  Services.prefs.setStringPref("vimma.update.appImageTries", tries);
  const before = (await checks()).length;
  await VimmaUpdates._startupCheck();
  await VimmaUpdates._replacing();
  Assert.equal((await checks()).length, before, "no check for an offer already refused");
  Assert.equal((await downloads()).length, 1, "and no second download");
  Services.prefs.clearUserPref("vimma.update.last");
});

add_task(async function a_download_that_keeps_failing_stops_after_three() {
  await freshInstall();
  await serve(await manifest());
  await fetch(`${FILES}?fail`);
  await checkAndReplace();
  for (let i = 0; i < 2; i++) {
    await fetch(`${FILES}?fail`);
    laterBy(60 * 60_000);
    await VimmaUpdates._startupCheck();
    await VimmaUpdates._replacing();
  }
  Assert.equal((await downloads()).length, 3, "three attempts");
  const tries = JSON.parse(Services.prefs.getStringPref("vimma.update.appImageTries"));
  Assert.deepEqual(tries, { buildId: "20991231000000", failures: 3, refused: false });
  const before = (await checks()).length;
  laterBy(60 * 60_000);
  await VimmaUpdates._startupCheck();
  await VimmaUpdates._replacing();
  Assert.equal((await checks()).length, before, "no fourth retry of its own");
  Assert.equal((await downloads()).length, 3);
  // The 12-hour check still tries, as before.
  laterBy(13 * 60 * 60_000);
  await VimmaUpdates._startupCheck();
  await VimmaUpdates._replacing();
  Assert.equal(await IOUtils.readUTF8(appImage), NEW, "replaced at the 12-hour check");
  Assert.ok(!Services.prefs.prefHasUserValue("vimma.update.appImageTries"), "tries forgotten");
});

add_task(async function an_unwritable_directory_is_not_checked_again_at_every_start() {
  await freshInstall();
  await serve(await manifest());
  await IOUtils.setPermissions(dir, 0o555);
  try {
    await checkAndReplace();
  } finally {
    await IOUtils.setPermissions(dir, 0o755);
  }
  const saved = Services.prefs.getStringPref("vimma.update.last");
  const tries = Services.prefs.getStringPref("vimma.update.appImageTries");
  restartWith(saved, 20 * 60_000);
  Services.prefs.setStringPref("vimma.update.appImageTries", tries);
  const before = (await checks()).length;
  await VimmaUpdates._startupCheck();
  Assert.equal((await checks()).length, before, "the 12-hour check, not every start");
  Services.prefs.clearUserPref("vimma.update.last");
});
