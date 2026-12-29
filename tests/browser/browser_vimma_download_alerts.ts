/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// docs/specs/download-notifications.md, delivery 2: the desktop notification when downloads end
// while no Vimma window is in use (behaviours 5 to 8, decisions 10 to 15). The alerts service is
// replaced by a mock, as Firefox's own alert tests do, so that nothing reaches the desktop's
// notification server. Under the harness one of its windows always has the focus, so the tests
// of the "not in use" case replace DownloadAlertWatch.inUse; the first test keeps the real one.

"use strict";

/* global vimmaStateOf, waitUntil, waitForNotice -- from head.js */
/* global expectUncaughtException -- the browser-chrome harness (browser-test.js) */

const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
const { Integration } = ChromeUtils.importESModule("resource://gre/modules/Integration.sys.mjs");
const { MockRegistrar } = ChromeUtils.importESModule(
  "resource://testing-common/MockRegistrar.sys.mjs",
);
const { DownloadConfig, DownloadAlertWatch } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/download-ops.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SJS = DIR + "file_vimma_downloads.sjs";
const RUN = Date.now();
const saveDir = PathUtils.join(PathUtils.tempDir, `vimma-download-alerts-${RUN}`);
const realInUse = DownloadAlertWatch.inUse;

type Shown = {
  name: string;
  title: string;
  text: string;
  clickable: boolean;
  private: boolean;
  silent: boolean;
  /** the observer the notification was shown with, as XPConnect hands it over */
  listener: unknown;
};

/** What the alerts service does on a click: tell the notification's observer. */
function click(alert: Shown | undefined) {
  const listener = alert?.listener as
    | ((subject: unknown, topic: string) => void)
    | { observe: (subject: unknown, topic: string, data: string) => void }
    | undefined;
  if (typeof listener === "function") listener(null, "alertclickcallback");
  else listener?.observe(null, "alertclickcallback", "");
}

/** The notifications shown, in order. */
const shown: Shown[] = [];
/** Whether the mock refuses a clickable alert, as libnotify does without `actions`. */
let noActions = false;
const mockAlerts = {
  QueryInterface: ChromeUtils.generateQI(["nsIAlertsService"]),
  showAlert(alert: nsIAlertNotification & Record<string, unknown>, listener?: unknown) {
    // A bare result code, as XPCOM components fail: the caller sees NS_ERROR_FAILURE.
    if (noActions && alert.textClickable) throw Cr.NS_ERROR_FAILURE;
    shown.push({
      name: alert.name as string,
      title: alert.title as string,
      text: alert.text as string,
      clickable: alert.textClickable as boolean,
      private: alert.inPrivateBrowsing as boolean,
      silent: alert.silent as boolean,
      listener: listener ?? null,
    });
  },
  showAlertNotification() {},
  closeAlert() {},
};

/** What reached DownloadIntegration's OS calls: a click must add nothing here. */
const calls: string[] = [];
const recorder = (base: object) => ({
  __proto__: base,
  launchFile(file: nsIFile) {
    calls.push(`launch ${file.path}`);
  },
  async showContainingDirectory(path: string) {
    calls.push(`show ${path}`);
  },
});

async function download(
  name: string,
  { short = false, list = Downloads.PUBLIC }: { short?: boolean; list?: string } = {},
) {
  const query = short ? `short&run=${RUN}` : "now";
  const d = await Downloads.createDownload({
    source: { url: `${SJS}?${query}&name=${name}`, isPrivate: list === Downloads.PRIVATE },
    target: PathUtils.join(saveDir, name),
  });
  await (await Downloads.getList(list)).add(d);
  await d.start().catch(() => {});
  return d;
}

/** A download that holds half way until `?release`. */
async function held(name: string, list: string = Downloads.PUBLIC) {
  const d = await Downloads.createDownload({
    source: { url: `${SJS}?hold&name=${name}`, isPrivate: list === Downloads.PRIVATE },
    target: PathUtils.join(saveDir, name),
  });
  await (await Downloads.getList(list)).add(d);
  const done = d.start();
  await waitUntil(() => d.hasProgress && d.currentBytes > 0, `${name} runs`);
  return { done };
}

async function clean() {
  const list = await Downloads.getList(Downloads.ALL);
  for (const d of await list.getAll()) {
    await list.remove(d);
    await d.finalize(true);
  }
  await PlacesUtils.history.clear();
  shown.length = 0;
  calls.length = 0;
  noActions = false;
  DownloadConfig.notify = "plain";
  DownloadAlertWatch.inUse = () => false;
  vimmaStateOf(window).notice.hide();
  // A failed end stays on the status bar until the picker opens: clear it as the picker does,
  // so that it does not reach the next test file.
  vimmaStateOf(window).downloads.clearEnd();
  await IOUtils.remove(saveDir, { recursive: true, ignoreAbsent: true });
  await IOUtils.makeDirectory(saveDir);
}

const PICKER_ID = "vimma-downloads-picker";
const pickerOpen = (win: BrowserWindow = window) =>
  !!(win.document.getElementById(PICKER_ID) as HTMLDialogElement | null)?.open;

add_task(async function setup() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.download.dir", saveDir],
      ["browser.download.folderList", 2],
      ["browser.download.always_ask_before_handling_new_types", false],
    ],
  });
  const cid = MockRegistrar.register("@mozilla.org/alerts-service;1", mockAlerts);
  Integration.downloads.register(recorder);
  await clean();
  registerCleanupFunction(async () => {
    MockRegistrar.unregister(cid);
    Integration.downloads.unregister(recorder);
    DownloadAlertWatch.inUse = realInUse;
    DownloadConfig.notify = "plain";
    await fetch(`${SJS}?release`);
    await clean();
    DownloadAlertWatch.inUse = realInUse;
    await IOUtils.remove(saveDir, { recursive: true, ignoreAbsent: true });
  });
});

add_task(async function test_no_alert_while_the_window_is_active() {
  DownloadAlertWatch.inUse = realInUse;
  await SimpleTest.promiseFocus(window);
  Assert.ok(realInUse(), "the harness's window is in use");
  await download("here.txt");
  await waitForNotice(/^downloaded here\.txt/);
  Assert.deepEqual(shown, [], "the notice is enough while Vimma is in use");
  await clean();
});

add_task(async function test_an_alert_without_a_name_while_no_window_is_active() {
  await download("payslip.txt");
  await waitUntil(() => shown.length === 1, "a notification");
  const [alert] = shown as [Shown];
  Assert.equal(alert.title, "Vimma");
  Assert.equal(alert.text, "Download finished", "no file name by default");
  Assert.equal(alert.name, "vimma-downloads");
  Assert.ok(alert.clickable, "a click opens the picker");
  Assert.ok(alert.silent, "no sound");
  Assert.ok(!alert.private);

  DownloadConfig.notify = "names";
  await download("report.txt");
  await waitUntil(() => shown.length === 2, "a second notification");
  Assert.equal(shown[1]?.text, "Download finished: report.txt");

  DownloadConfig.notify = "off";
  // A fresh notice, not one joined to report.txt's.
  vimmaStateOf(window).notice.hide();
  await download("off.txt");
  await waitForNotice(/^downloaded off\.txt/);
  Assert.equal(shown.length, 2, "notify off: none");
  await clean();
});

add_task(async function test_a_failure_notifies_at_once_and_the_rest_waits_for_the_last() {
  const first = await held("long.bin");
  await download("quick.txt");
  await waitForNotice(/^downloaded quick\.txt/);
  Assert.deepEqual(shown, [], "nothing while another download runs");

  await download("broken.bin", { short: true });
  await waitUntil(() => shown.length === 1, "a failure notifies at once");
  Assert.equal(shown[0]?.text, "2 downloads ended: 1 failed");

  await fetch(`${SJS}?release`);
  await first.done;
  await waitUntil(() => shown.length === 2, "the last end notifies");
  Assert.equal(shown[1]?.text, "3 downloads ended: 1 failed", "it repeats what it replaces");
  Assert.equal(shown[1]?.name, shown[0]?.name, "the same name replaces the earlier one");
  await clean();
});

add_task(async function test_a_private_download_is_never_named() {
  DownloadConfig.notify = "names";
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await download("secret.txt", { list: Downloads.PRIVATE });
  await waitUntil(() => shown.length === 1, "a notification");
  Assert.equal(shown[0]?.text, "Download finished", "never named, whatever notify says");
  Assert.ok(shown[0]?.private, "flagged private, so macOS removes it with the session");
  Assert.equal(shown[0]?.name, "vimma-downloads-private");
  await BrowserTestUtils.closeWindow(priv);
  await clean();
});

add_task(async function test_a_private_sessions_ends_go_with_it() {
  let priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const running = await held("first-session.bin", Downloads.PRIVATE);
  await download("early.txt", { list: Downloads.PRIVATE });
  await waitForNotice(/^downloaded early\.txt/, priv);
  Assert.deepEqual(shown, [], "it waits for the running download");
  const exited = TestUtils.topicObserved("last-pb-context-exited");
  await BrowserTestUtils.closeWindow(priv);
  await exited;
  await running.done.catch(() => {});

  priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await download("next.txt", { list: Downloads.PRIVATE });
  // The notice and the notification come from the same end, the notice first.
  await waitForNotice(/^downloaded next\.txt/, priv);
  Assert.deepEqual(
    shown.map((a) => a.text),
    ["Download finished"],
    "one, for this session's download: the earlier session's are not reported",
  );
  await BrowserTestUtils.closeWindow(priv);
  await fetch(`${SJS}?release`);
  await clean();
});

add_task(async function test_clicking_the_alert_opens_the_picker_and_no_file() {
  await download("clicked.txt");
  await waitUntil(() => shown.length === 1, "a notification");
  Assert.ok(!pickerOpen(), "the picker is closed");
  Assert.ok(shown[0]?.listener, "it has an observer for the click");
  click(shown[0]);
  await waitUntil(() => pickerOpen(), "the click opens the downloads picker");
  Assert.deepEqual(calls, [], "no file was opened or shown");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !pickerOpen(), "Esc closes it");
  await clean();
});

add_task(async function test_an_alert_the_server_refuses_as_clickable_is_shown_without_the_click() {
  noActions = true;
  // XPConnect reports the mock's refusal, as it would a real component's.
  expectUncaughtException();
  await download("plain.txt");
  await waitUntil(() => shown.length === 1, "shown again without the click");
  Assert.equal(shown[0]?.text, "Download finished");
  Assert.ok(!shown[0]?.clickable, "without the click action");
  await clean();
});

add_task(async function test_an_agent_download_raises_no_alert() {
  // A path in the agent's folders makes it an agent download (docs/security/12-agents-mcp.md M11).
  const dir = PathUtils.join(PathUtils.profileDir, "vimma-agent-refused");
  await IOUtils.makeDirectory(dir);
  const path = PathUtils.join(dir, "agent.bin");
  await IOUtils.write(path, new TextEncoder().encode("hello"));
  const agent = await Downloads.createDownload({
    source: `${SJS}?now&name=agent.bin`,
    target: path,
    succeeded: true,
    startTime: new Date(),
  });
  await agent.refresh();
  await (await Downloads.getList(Downloads.PUBLIC)).add(agent);
  await download("marker.txt");
  await waitUntil(() => shown.length >= 1, "the marker's notification");
  Assert.deepEqual(
    shown.map((a) => a.text),
    ["Download finished"],
    "one, for the user's own download only",
  );
  await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
  await clean();
});
