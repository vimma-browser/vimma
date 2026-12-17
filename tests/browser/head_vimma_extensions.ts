/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Fixture add-ons for the extension layer's mochitests (docs/specs/keyboard-logins.md, decision
// 13): an extension installed through the AddonManager, as a user's is, with a toolbar button
// (its popup, or a click) and the commands a test names. Each `commands.onCommand` sends
// `command:<name>` to the test with what the extension could then do on the selected tab
// through `activeTab`, so a test sees both that a command ran and what it was given. Loaded with
// Services.scriptloader.loadSubScript into the test's scope; the add-ons are removed when the
// test file ends.

"use strict";

/* exported installFixtureAddon, fixturePopupFocused, focusWindowContent */

/**
 * One command of a fixture add-on: its name alone, or with the description and the shortcut its
 * manifest declares (`suggested_key.default`).
 */
type FixtureCommand = string | { name: string; description?: string; shortcut?: string };
/**
 * What a command sent: `n` counts the commands the add-on has run since it started, so a run that
 * should not have happened shows as a count one too high; `tabUrl` is the tab the event named
 * (null without `activeTab` on it); `page` is the selected tab's address as a script the add-on
 * ran there read it, or `refused: <why>` when Firefox would not let it.
 */
type FixtureCommandRun = { n: number; tabUrl: string | null; page: string };
type FixtureAddon = {
  id: string;
  ext: ExtensionWrapper;
  /** the next run of `name` */
  command: (name: string) => Promise<FixtureCommandRun>;
  /**
   * the selected tab's address as the add-on's own script reads it now, outside a command, or
   * `refused: <why>`
   */
  probe: () => Promise<string>;
};

const fixtureExtensions: { id: string; ext: ExtensionWrapper }[] = [];

// A disabled fixture refuses unload(); it is uninstalled through the AddonManager instead, so no
// add-on outlives its test file.
registerCleanupFunction(async () => {
  const manager = ChromeUtils.importESModule(
    "resource://gre/modules/AddonManager.sys.mjs",
  ).AddonManager;
  for (const { id, ext } of fixtureExtensions.splice(0)) {
    await ext.unload().catch(() => {});
    await (await manager.getAddonByID(id))?.uninstall();
  }
});

/**
 * The background script: every argument is JSON, so nothing a test writes runs as code.
 * @param click  the button has no popup and reports its click
 * @param fieldCommand  the command that adds a field to the selected tab's page and focuses it,
 *   as a password manager's fill does
 */
function fixtureBackground(click: boolean, fieldCommand: string | null) {
  return `"use strict";
let runs = 0;
async function probe() {
  try {
    const [href] = await browser.tabs.executeScript({ code: "location.href" });
    return String(href);
  } catch (e) {
    return "refused: " + e.message;
  }
}
// browser.commands exists only for an add-on whose manifest declares commands.
browser.commands?.onCommand.addListener(async (name, tab) => {
  const n = ++runs;
  if (name === ${JSON.stringify(fieldCommand)}) {
    await browser.tabs.executeScript({
      code: "{ const f = document.createElement('input'); document.body.append(f); f.focus(); }",
    });
  }
  const tabUrl = tab && tab.url ? tab.url : null;
  browser.test.sendMessage("command:" + name, { n, tabUrl, page: await probe() });
});
browser.test.onMessage.addListener(async (msg) => {
  if (msg === "probe") browser.test.sendMessage("probe", await probe());
});
${click ? `browser.browserAction.onClicked.addListener(() => browser.test.sendMessage("clicked"));` : ""}
browser.test.sendMessage("background-ready");
`;
}

/**
 * Installs a fixture add-on and waits for its background script. Its options:
 *
 * - `name`: the add-on's name; its id when left out
 * - `popup`: the button opens a popup (`popup.html`, which has a field and sends `popup-ready`);
 *   false: the button's click sends `clicked`
 * - `button`: false: no toolbar button at all
 * - `fieldCommand`: one of `commands` that, run, adds a field to the selected tab's page and
 *   focuses it before it reports its run
 * - `privateAllowed`: allowed in private windows
 * - `manifest`: more manifest keys (a `page_action`)
 * - `files`: more files (a content script), or one that replaces the fixture's own; a background
 *   script of its own sends `background-ready` too
 */
async function installFixtureAddon({
  id,
  name = id,
  commands = [],
  popup = false,
  button = true,
  privateAllowed = false,
  fieldCommand,
  manifest = {},
  files = {},
}: {
  id: string;
  name?: string;
  commands?: FixtureCommand[];
  popup?: boolean;
  button?: boolean;
  fieldCommand?: string;
  privateAllowed?: boolean;
  manifest?: Record<string, unknown>;
  files?: Record<string, string>;
}): Promise<FixtureAddon> {
  const declared: Record<string, { description?: string; suggested_key?: { default: string } }> =
    {};
  for (const c of commands) {
    const { name: command, description, shortcut } = typeof c === "string" ? { name: c } : c;
    declared[command] = {
      ...(description === undefined ? {} : { description }),
      ...(shortcut === undefined ? {} : { suggested_key: { default: shortcut } }),
    };
  }
  const ext: ExtensionWrapper = ExtensionTestUtils.loadExtension({
    useAddonManager: "permanent",
    incognitoOverride: privateAllowed ? "spanning" : "not_allowed",
    manifest: {
      name,
      version: "1.0",
      browser_specific_settings: { gecko: { id } },
      permissions: ["activeTab"],
      background: { scripts: ["background.js"] },
      ...(button ? { browser_action: popup ? { default_popup: "popup.html" } : {} } : {}),
      ...(commands.length ? { commands: declared } : {}),
      ...manifest,
    },
    files: {
      "background.js": fixtureBackground(button && !popup, fieldCommand ?? null),
      "popup.html": `<!doctype html><meta charset=utf-8><input id=i><script src=popup.js></script>`,
      "popup.js": `browser.test.sendMessage("popup-ready");`,
      ...files,
    },
  });
  fixtureExtensions.push({ id, ext });
  await ext.startup();
  await ext.awaitMessage("background-ready");
  return {
    id,
    ext,
    command: (command) => ext.awaitMessage(`command:${command}`) as Promise<FixtureCommandRun>,
    probe: async () => {
      const reply = ext.awaitMessage("probe");
      ext.sendMessage("probe");
      return (await reply) as string;
    },
  };
}

/** Whether focus is inside an add-on's popup in `win`. */
function fixturePopupFocused(win: Window = window) {
  return !!win.document.activeElement?.classList?.contains("webextension-popup-browser");
}

/**
 * head.js's focusContent for a browser of any window (a private one): focuses it and resolves
 * once its page has focus.
 */
async function focusWindowContent(browser: XULBrowserElement) {
  await SimpleTest.promiseFocus(browser);
  Assert.equal(browser.ownerDocument.activeElement, browser, "focus is in the content browser");
  Assert.ok(
    await SpecialPowers.spawn(browser, [], () => content.document.hasFocus()),
    "the page has focus",
  );
}
