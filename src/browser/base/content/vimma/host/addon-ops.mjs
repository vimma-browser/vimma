/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The add-on picker's and `:addon`'s operations (docs/specs/addon-manager.md) over Firefox's
// AddonManager, the way about:addons does them (toolkit/mozapps/extensions/content/), and the
// extension layer's one path that runs an add-on's button or command (runAddonTarget,
// docs/specs/keyboard-logins.md decision 13). Every op looks the add-on up again by id through
// core's filter, so a system, built-in or hidden add-on is never acted on. Chrome-only: VimmaHost
// runs these from keys and the command line, nothing from page content. Each op returns the text
// for the notice, or null.

import {
  commandItems,
  commandRecords,
  noCommandsText,
  shortcutTakenBy,
} from "../core/addon-commands.mjs";
import { parseAddonTarget, planAddonRun } from "../core/addon-run.mjs";
import {
  addonChanged,
  addonItems,
  bestAddon,
  isListedAddon,
  removeAddonQuestion,
} from "../core/addons.mjs";
import { Toolbar } from "../ui/toolbar.mjs";

/** @import { AddonRunState, AddonTarget } from "../core/addon-run.mjs" */
/** @import { AddonItem, AddonRecord } from "../core/addons.mjs" */
/** @import { AddonOp } from "../core/picker.mjs" */
/** @import { WindowState } from "./VimmaHost.sys.mjs" */
/** @import { CommandItem, CommandRecord, DeclaredCommand } from "../core/addon-commands.mjs" */
/** @import { Keymap } from "../core/keymap.mjs" */

const lazy =
  /** @type {Lazy<"AddonManager" | "ExtensionPermissions" | "PrivateBrowsingUtils" | "ViewPopup">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  AddonManager: "resource://gre/modules/AddonManager.sys.mjs",
  ExtensionPermissions: "resource://gre/modules/ExtensionPermissions.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  ViewPopup: "resource:///modules/ExtensionPopups.sys.mjs",
});
const addonManager = () => lazy.AddonManager;
const extensionPermissions = () => lazy.ExtensionPermissions;

/** about:addons' "Run in Private Windows" permission (components/addon-card.mjs). */
const PRIVATE_BROWSING_PERM = "internal:privateBrowsingAllowed";

/**
 * The permissions object ExtensionPermissions.add/remove take; a new one each call, because
 * they write into it (`data_collection`).
 */
const privateBrowsingPerms = () => ({ permissions: [PRIVATE_BROWSING_PERM], origins: [] });

export const ADDON_GONE = "that add-on is gone";

/**
 * Keyboard logins and the extension layer (docs/specs/keyboard-logins.md, Delivery) stay hidden
 * until the pull request that finishes them removes this pref (CONTRIBUTING.md, "Unfinished
 * features").
 */
export const KEYBOARD_LOGINS_PREF = "vimma.feature.keyboard_logins";

/** Whether keyboard logins are on, read at each call so that a change of the pref applies. */
export function keyboardLoginsOn() {
  return Services.prefs.getBoolPref(KEYBOARD_LOGINS_PREF, false);
}

/** Hidden while the pref is off: ids for the command line, names for ctrl+b ? and about:vimma. */
export const KEYBOARD_LOGINS_IDS = Object.freeze(["login.fill", "addons.commands"]);
export const KEYBOARD_LOGINS_NAMES = Object.freeze(["login_fill", "addon_commands"]);

/**
 * `addons.run`, the action of an `[addons.keys]` binding (docs/specs/keyboard-logins.md
 * behaviour 12). Resolves to the notice's text, or null for an action without a target.
 * @param {WindowState} s
 * @param {AddonTarget | undefined} target  fixed when config.toml loaded (decision 10)
 * @returns {Promise<string | null>}
 */
export async function runAddonKey(s, target) {
  // The keymap is compiled without Firefox, so a table written while the pref is off still binds
  // its keys; a press says so instead of running anything.
  if (!keyboardLoginsOn()) return "[addons.keys] is not available in this build";
  if (!target) return null;
  return runAddonTarget(s.win, target);
}

/**
 * `addons.commands`, and `c` in the add-on picker with that add-on's id: the picker of every
 * add-on's commands (docs/specs/keyboard-logins.md behaviour 11). The rows are read once, while
 * the add-on picker stays open; it gives way only to a list with something in it, and only if
 * it is still open by then (Esc, Enter or a tab change while the rows were read means the user
 * has gone on).
 * @param {WindowState} s
 * @param {string | null} [addonId]  one add-on's commands only
 * @returns {Promise<string | null>}
 */
export async function openAddonCommands(s, addonId = null) {
  // A key bound to addon_commands, or a `:addoncommands` binding, reaches here while it is hidden.
  if (!keyboardLoginsOn()) return 'not a command: "addoncommands"';
  const items = await addonCommandItems(addonId, s.keymap);
  if (addonId === null) {
    s.commandPicker.openWith(items);
    return null;
  }
  if (!s.addonPicker.isOpen) return null;
  if (!items.length) {
    const item = (await addonPickerItems()).find((i) => i.addonId === addonId);
    if (!item) return ADDON_GONE;
    return noCommandsText({
      name: item.display,
      enabled: item.enabled,
      running: !!runningPolicy(addonId),
    });
  }
  s.addonPicker.close();
  s.commandPicker.openWith(items);
  return null;
}

/**
 * The command picker's rows: one add-on's commands, or every add-on's for null, each marked
 * with what in `keymap` takes its shortcut's chord (keyboard-logins decision 11).
 * @param {string | null} addonId
 * @param {Keymap} keymap
 * @returns {Promise<CommandItem[]>}
 */
export async function addonCommandItems(addonId, keymap) {
  const mac = Services.appinfo.OS === "Darwin";
  return commandItems(await addonCommandRecords(addonId), {
    taken: (shortcut) => shortcutTakenBy(shortcut, keymap, { mac }),
  });
}

/**
 * Enter on a row of the command picker: the row's command through the extension layer. The id
 * is the row's own (commandItems' commandId), which the user picked (docs/security/05-add-ons.md,
 * A4); a button command is the button there.
 * @param {BrowserWindow} win
 * @param {string} id
 * @returns {Promise<string | null>}
 */
export async function runCommandRow(win, id) {
  const parsed = parseAddonTarget(id);
  // commandRecords lists only commands whose row parses back; one that does not runs nothing.
  if (!("target" in parsed)) return parsed.error;
  return runAddonTarget(win, parsed.target);
}

/**
 * Every installed extension, as core reads them.
 * @returns {Promise<{ records: AddonRecord[], byId: Map<string, AddonWrapper> }>}
 */
async function readAddons() {
  const AddonManager = addonManager();
  const [addons, installs] = await Promise.all([
    AddonManager.getAddonsByTypes(["extension"]),
    AddonManager.getAllInstalls(),
  ]);
  const updating = new Set(installs.flatMap((i) => (i.existingAddon ? [i.existingAddon.id] : [])));
  const records = await Promise.all(
    addons.map(async (a) => {
      /** @type {AddonRecord} */
      const record = {
        id: a.id,
        name: a.name ?? a.id,
        version: a.version ?? "",
        type: a.type,
        enabled: !a.userDisabled,
        isSystem: !!a.isSystem,
        isBuiltin: !!a.isBuiltin,
        hidden: !!a.hidden,
        privateAllowed: false,
        update: updating.has(a.id) || !!a.pendingUpgrade,
      };
      if (a.incognito !== "not_allowed" && !record.hidden && !record.isSystem) {
        const perms = await extensionPermissions().get(a.id);
        record.privateAllowed = perms.permissions.includes(PRIVATE_BROWSING_PERM);
      }
      return record;
    }),
  );
  return { records, byId: new Map(addons.map((a) => [a.id, a])) };
}

/**
 * The picker's rows.
 * @returns {Promise<AddonItem[]>}
 */
export async function addonPickerItems() {
  return addonItems((await readAddons()).records);
}

/**
 * The listed add-on with `id`, as item and AddonManager wrapper, or null (gone, or never
 * listed: system, built-in, hidden).
 * @param {string} id
 * @returns {Promise<{ item: AddonItem, addon: AddonWrapper } | null>}
 */
async function listed(id) {
  const { records, byId } = await readAddons();
  const item = addonItems(records).find((i) => i.addonId === id);
  const addon = byId.get(id);
  return item && addon ? { item, addon } : null;
}

/**
 * @param {AddonWrapper} addon
 * @param {"PERM_CAN_UNINSTALL" | "PERM_CAN_ENABLE" | "PERM_CAN_DISABLE" | "PERM_CAN_UPGRADE"
 *   | "PERM_CAN_CHANGE_PRIVATEBROWSING_ACCESS"} name
 */
function can(addon, name) {
  return !!(addon.permissions & addonManager()[name]);
}

/** Names of the listed add-ons, for `:addon` Tab completion; kept fresh by a listener. */
/** @type {string[]} */
let names = [];
let watching = false;

async function refreshNames() {
  try {
    names = (await addonPickerItems()).map((i) => i.display);
  } catch (e) {
    console.error("vimma: add-on names", e);
  }
}

/**
 * The names `:addon` completes. The first call starts an AddonManager listener that keeps them
 * current (install, remove, enable, disable).
 * @returns {readonly string[]}
 */
export function addonNames() {
  if (!watching) {
    watching = true;
    const refresh = () => void refreshNames();
    addonManager().addAddonListener({
      onInstalled: refresh,
      onUninstalled: refresh,
      onEnabled: refresh,
      onDisabled: refresh,
      onPropertyChanged: refresh,
    });
    refresh();
  }
  return names;
}

/**
 * The add-on's toolbar button as a click, through Firefox's own keyboard path (the
 * `_execute_action` shortcut's `triggerAction`): its popup, which takes focus, or its `onClicked`
 * command. A button in the Unified Extensions panel opens that panel first and the popup anchors
 * there. Only runAddonTarget calls it, after its checks.
 * @param {BrowserWindow} win
 * @param {AddonItem} item
 * @param {WebExtensionPolicy} policy
 * @param {() => void} beforeRun  run right before the button is pressed, only when it is
 * @returns {string | null}
 */
function pressButton(win, item, policy, beforeRun) {
  const action = win.gUnifiedExtensions?.browserActionFor(policy);
  if (!action) return `${item.display}: no popup or button`;
  beforeRun();
  // A hidden toolbar shows in full first, so the popup hangs from its own button or the
  // extensions menu as with the toolbar shown (docs/specs/toolbar-toggle.md decision 10).
  const extension = policy.extension;
  const popupOf = () => lazy.ViewPopup.for(extension, win);
  // The press closes a popup of the extension that is open or opening, unless only preloaded
  // (ext-browserAction.js, triggerAction): the same test as Firefox's.
  const opens =
    !!action.action?.getPopupUrl?.(win.gBrowser.selectedTab) &&
    (!popupOf() || !!action.pendingPopup);
  if (opens) Toolbar.get(win)?.holdForPopup("addon", "full");
  action.triggerAction(win);
  if (opens) lastPopupFocus = focusPopupOnceLoaded(win, popupOf).catch(() => "gone");
  return null;
}

/** How long the popup of a press may take to show before it is no longer waited for. */
const POPUP_SHOW_WAIT_MS = 5000;
/** The popup has its final size once it has not resized or moved for this long... */
const POPUP_SETTLE_MS = 100;
/** ...or after this long, for a page that keeps resizing. */
const POPUP_SETTLE_MAX_MS = 1000;

/**
 * What the grab of the last popup Vimma opened, in any window, did, for the tests: "focused",
 * "kept" (focus was already in the popup, or the user had moved it elsewhere), or "gone" (the
 * popup closed or never showed). It stays pending when the window closes first.
 * @type {Promise<"focused" | "kept" | "gone">}
 */
export let lastPopupFocus = Promise.resolve("gone");

/**
 * Gives the popup of a press the keys once its page has loaded and the panel has its final
 * size, as Firefox's own grab means to. Firefox asks for focus once, from the panel's first
 * `popuppositioned` (ExtensionPopups.sys.mjs, BasePopup.handleEvent, `Extension:GrabFocus`).
 * Firefox's request follows the page's load, but opened from the keyboard the popup has no page
 * preloaded on mousedown, so its panel opens small, then grows and moves once the page has
 * loaded, around the time of that one request. On Hyprland such a popup was seen to open
 * without the keys, typed letters going nowhere, while a click on the button worked
 * (docs/specs/keyboard-logins.md, decision 5). This grab comes after the growth (or after
 * POPUP_SETTLE_MAX_MS), from the parent, onto the popup's `<browser>`, and only while the
 * window's focus is on
 * nothing: the panel takes it from the page when it opens (nsXULPopupManager), so focus on an
 * element means it is in the popup already or the user moved it (the address bar, a picker of
 * Vimma's). Only this extension's next popup in this window is looked after, and it stops
 * there: it is the popup of this press.
 * @param {BrowserWindow} win
 * @param {() => ExtensionViewPopup | undefined} popupOf  the extension's popup in `win`, if any
 * @returns {Promise<"focused" | "kept" | "gone">}
 */
function focusPopupOnceLoaded(win, popupOf) {
  return new Promise((resolve) => {
    /** @param {Event} event */
    const onLoaded = (event) => {
      // Another extension's popup has a browser of its own.
      const popup = popupOf();
      if (!popup || popup.browser !== event.target) return;
      stop();
      resolve(grabWhenSettled(win, popup));
    };
    const stop = () => {
      win.removeEventListener("WebExtPopupLoaded", onLoaded, true);
      win.clearTimeout(timer);
    };
    const timer = win.setTimeout(() => {
      stop();
      resolve("gone");
    }, POPUP_SHOW_WAIT_MS);
    // ViewPopup.attach dispatches it on the popup's browser once the panel shows it.
    win.addEventListener("WebExtPopupLoaded", onLoaded, true);
  });
}

/**
 * The grab itself, after the popup's page has loaded and its panel stopped resizing and moving.
 * @param {BrowserWindow} win
 * @param {ExtensionViewPopup} popup
 * @returns {Promise<"focused" | "kept" | "gone">}
 */
async function grabWhenSettled(win, popup) {
  const { browser, panel } = popup;
  try {
    await popup.browserLoaded;
  } catch {
    return "gone"; // destroyed before its page loaded
  }
  await new Promise((resolve) => {
    /** @type {number | undefined} */
    let quiet;
    const done = () => {
      win.clearTimeout(quiet);
      win.clearTimeout(cap);
      browser.removeEventListener("WebExtPopupResized", again);
      panel?.removeEventListener("popuppositioned", again);
      resolve(undefined);
    };
    const again = () => {
      win.clearTimeout(quiet);
      quiet = win.setTimeout(done, POPUP_SETTLE_MS);
    };
    const cap = win.setTimeout(done, POPUP_SETTLE_MAX_MS);
    browser.addEventListener("WebExtPopupResized", again);
    panel?.addEventListener("popuppositioned", again);
    again();
  });
  try {
    await win.promiseDocumentFlushed(() => {});
  } catch {
    return "gone"; // the window is closing
  }
  if (popup.destroyed || panel?.state !== "open" || !browser.isConnected) return "gone";
  if (win.document.commandDispatcher?.focusedElement) return "kept";
  browser.focus();
  return "focused";
}

/**
 * The commands the add-on declares, with a shortcut or without; none for an add-on whose
 * manifest has no `commands` (it has no shortcuts object, ext-commands.js onManifestEntry).
 * @param {WebExtensionPolicy | null} policy
 */
async function declaredCommands(policy) {
  const shortcuts = policy?.extension?.shortcuts;
  return shortcuts ? shortcuts.allCommands() : [];
}

/**
 * The running extension of a listed, enabled add-on, or null: one blocklisted, unsigned or
 * failing to start is enabled in the AddonManager's sense but has no active policy.
 * @param {string} id
 */
function runningPolicy(id) {
  const policy = globalThis.WebExtensionPolicy.getByID(id);
  return policy?.active ? policy : null;
}

/**
 * Whether the run may still go ahead after the awaits of the lookup, checked with no await
 * between it and the call: the same running extension, still allowed in a private window, and
 * the key's window and tab still the ones the extension's `activeTab` goes to. Firefox gives
 * activeTab to the selected tab of the most recent browser window at the time of the call
 * (ext-commands.js, tabTracker.activeTab), not to the window it was asked from.
 * @param {BrowserWindow} win
 * @param {MozTabbrowserTab} tab  the tab selected when the key was pressed
 * @param {WebExtensionPolicy} policy
 * @param {boolean} privateWindow
 * @returns {string | null} why not
 */
function stillTheSame(win, tab, policy, privateWindow) {
  if (runningPolicy(policy.id) !== policy) return "the add-on changed: press the key again";
  if (privateWindow && !policy.privateBrowsingAllowed) {
    return "the add-on changed: press the key again";
  }
  if (Services.wm.getMostRecentWindow("navigator:browser") !== win) {
    return "the window changed: press the key again";
  }
  if (win.gBrowser.selectedTab !== tab) return "the tab changed: press the key again";
  return null;
}

/**
 * The one way Vimma runs something of an extension (docs/specs/keyboard-logins.md decisions 5, 6
 * and 13): looks the add-on up again by id through the add-on picker's filter, reads the
 * commands it declares, takes core's planAddonRun, then makes one of the two calls Firefox's own
 * key listener makes (ExtensionShortcuts.sys.mjs, buildKey): `triggerAction` for the button,
 * `shortcuts.onCommand(name)` for a command, which gives the extension `activeTab` on the
 * selected tab as its own shortcut would. It has no gate of its own and no caller outside host/:
 * the target comes only from config.toml, the table of password managers or the row or name the
 * user picked (docs/security/05-add-ons.md, A4), never from a page, an actor message or the
 * control socket.
 * @param {BrowserWindow} win  the window of the key, whose selected tab the extension is given;
 *   a run whose window or tab changed while the add-on was looked up runs nothing
 * @param {AddonTarget} target
 * @param {{ missing?: "refuse" | "popup", label?: string, tab?: MozTabbrowserTab }} [options]
 *   missing: what a command the add-on does not declare does; label: the name to say when the
 *   add-on is not installed; tab: the tab selected when the key was pressed, for a caller that
 *   awaited before calling (else the one selected now)
 * @returns {Promise<string | null>} the notice's text
 */
export async function runAddonTarget(win, target, { missing = "refuse", label, tab } = {}) {
  const keyTab = tab ?? win.gBrowser.selectedTab;
  const privateWindow = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
  const found = await listed(target.id);
  const policy = found?.item.enabled ? runningPolicy(target.id) : null;
  if (found?.item.enabled && !policy) {
    // Core's text for the name, so a name cannot carry control characters into the notice.
    const gone = planAddonRun(target, null, { privateWindow, label: found.item.display });
    return "refuse" in gone ? gone.refuse.replace(/ is not installed$/, " is not running") : null;
  }
  /** @type {AddonRunState | null} */
  const state = found && {
    name: found.item.display,
    enabled: found.item.enabled,
    // Both the permission the picker shows and the running extension's own flag, which is
    // what Firefox's key set checks (registerKeysToDocument): either one's no refuses.
    privateAllowed: found.item.privateAllowed && !!policy?.privateBrowsingAllowed,
    commands: (await declaredCommands(policy)).map((c) => c.name),
  };
  const plan = planAddonRun(target, state, { privateWindow, missing, label });
  if ("refuse" in plan) return plan.refuse;
  // planAddonRun refuses a missing or disabled add-on, and a running one has its policy.
  if (!found || !policy) return null;
  const changed = stillTheSame(win, keyTab, policy, privateWindow);
  if (changed) return changed;
  // The run is the user's own action on the tab, as a key the page gets is, so it ends the hold
  // of Esc (docs/security/13-page-modes.md, K4) right before the call, and only when something
  // runs: a field the extension focuses in answer, or its frame in the page, takes the keys. A
  // Vimma key never ends that hold by itself. Imported at the call: VimmaHost imports this
  // module, and a static import back would make the two depend on which loads first.
  const beforeRun = () =>
    ChromeUtils.importESModule(
      "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
    ).VimmaHost.onUserClick(keyTab.linkedBrowser);
  if (plan.run === "command") {
    const shortcuts = policy.extension.shortcuts;
    if (!shortcuts) return null;
    beforeRun();
    shortcuts.onCommand(plan.command);
    return null;
  }
  return pressButton(win, found.item, policy, beforeRun) ?? plan.notice ?? null;
}

/**
 * Ids of the enabled, listed add-ons that are running: what the login key's `"auto"` chooses
 * among (core `page/logins.mjs`, resolveLoginManager).
 * @returns {Promise<string[]>}
 */
export async function enabledAddonIds() {
  return (await addonPickerItems())
    .filter((i) => i.enabled && runningPolicy(i.addonId))
    .map((i) => i.addonId);
}

/**
 * Every command the enabled, listed, running add-ons declare, in each add-on's own order; one
 * add-on's with `addonId`. Core's commandRecords leaves out what the layer would not run (page
 * actions, sidebars, a name parseAddonTarget refuses). The description and shortcut are the
 * add-on's own text, for the picker to render as text.
 * @param {string | null} [addonId]
 * @returns {Promise<CommandRecord[]>}
 */
export async function addonCommandRecords(addonId = null) {
  // Core's filter first, so no system, built-in or hidden add-on's commands are even read.
  const running = (await readAddons()).records.filter(
    (r) =>
      isListedAddon(r) &&
      r.enabled &&
      (addonId === null || r.id === addonId) &&
      runningPolicy(r.id),
  );
  /** @type {Map<string, readonly DeclaredCommand[]>} */
  const declared = new Map(
    await Promise.all(
      running.map(
        async (r) => /** @type {const} */ ([r.id, await declaredCommands(runningPolicy(r.id))]),
      ),
    ),
  );
  return commandRecords(running, (id) => declared.get(id));
}

/**
 * `:addon <name>`: the best match's button, through the extension layer.
 * @param {BrowserWindow} win
 * @param {string} text
 * @returns {Promise<string | null>}
 */
export async function openAddonByName(win, text) {
  // The tab of the key, before the lookup of the names awaits.
  const tab = win.gBrowser.selectedTab;
  const item = bestAddon(await addonPickerItems(), text);
  if (!item) return `no add-on matches "${text}"`;
  return runAddonTarget(win, { id: item.addonId, command: null }, { tab });
}

/**
 * Enter in the picker: the add-on with `id`'s button, through the extension layer. A row whose
 * add-on went away while the picker was open says so as the picker's other keys do.
 * @param {BrowserWindow} win
 * @param {string} id
 * @returns {Promise<string | null>}
 */
export async function openAddonById(win, id) {
  const target = { id, command: null };
  const said = await runAddonTarget(win, target);
  const missing = planAddonRun(target, null, { privateWindow: false });
  return "refuse" in missing && said === missing.refuse ? ADDON_GONE : said;
}

/**
 * `o`: the options page in a tab (a tab already showing it is selected), as about:addons'
 * openOptionsInTab, also for an inline options page; without one, about:addons' details.
 * @param {BrowserWindow} win
 * @param {string} id
 * @returns {Promise<string | null>}
 */
export async function openAddonOptions(win, id) {
  const found = await listed(id);
  if (!found) return ADDON_GONE;
  const w = win;
  const url = found.addon.optionsURL;
  if (url) {
    w.switchToTabHavingURI(url, true, {
      relatedToCurrent: true,
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
    return null;
  }
  await w.BrowserAddonUI.manageAddon(id);
  return `${found.item.display} has no options page: its about:addons details`;
}

/**
 * `x`: enable or disable.
 * @param {string} id
 * @returns {Promise<string | null>}
 */
export async function toggleAddon(id) {
  const found = await listed(id);
  if (!found) return ADDON_GONE;
  const { addon, item } = found;
  if (item.enabled) {
    if (!can(addon, "PERM_CAN_DISABLE")) return `${item.display} cannot be disabled (policy)`;
    await addon.disable();
    return `${item.display} disabled`;
  }
  if (!can(addon, "PERM_CAN_ENABLE")) return `${item.display} cannot be enabled (policy)`;
  await addon.enable();
  return `${item.display} enabled`;
}

/**
 * `d`: removes the add-on once the user has answered y. The yes stands for the add-on as asked
 * about: gone, renamed or updated by then, nothing is removed (as closeWorkspace's guard).
 * @param {string} id
 * @param {(question: string, yes: () => void) => void} ask
 * @param {(text: string) => void} say  the notice, after the answer
 * @returns {Promise<string | null>} why not, before asking
 */
export async function removeAddon(id, ask, say) {
  const found = await listed(id);
  if (!found) return ADDON_GONE;
  if (!can(found.addon, "PERM_CAN_UNINSTALL")) return `${found.item.display} cannot be removed`;
  const asked = found.item;
  ask(removeAddonQuestion(asked), async () => {
    try {
      const now = await listed(id);
      if (addonChanged(asked, now?.item)) {
        say(`remove: "${asked.display}" changed since you were asked; nothing was removed`);
        return;
      }
      if (!now) return; // addonChanged said gone: not reached
      await now.addon.uninstall();
      say(`removed "${asked.display}"`);
    } catch (e) {
      say(`remove: ${/** @type {Error} */ (e)?.message ?? e}`);
    }
  });
  return null;
}

/**
 * `u`: asks the add-on's update server, as about:addons' "Check for Updates" does, and says
 * what came back. It never installs: an update that asks for new permissions must go through
 * Firefox's own prompt (background updates, about:addons).
 * @param {string} id
 * @returns {Promise<string>}
 */
export async function checkAddonUpdate(id) {
  const found = await listed(id);
  if (!found) return ADDON_GONE;
  const { addon, item } = found;
  if (!can(addon, "PERM_CAN_UPGRADE")) return `${item.display}: updates are not checked`;
  const AddonManager = addonManager();
  return new Promise((resolve) => {
    let done = false;
    const finish = (/** @type {string} */ text) => {
      if (!done) resolve(text);
      done = true;
    };
    addon.findUpdates(
      {
        onUpdateAvailable: (_a, install) =>
          finish(`${item.display}: update ${install.version} available (install: about:addons)`),
        onNoUpdateAvailable: () => finish(`${item.display}: no update`),
        onUpdateFinished: (_a, error) =>
          finish(
            error === AddonManager.UPDATE_STATUS_NO_ERROR
              ? `${item.display}: no update`
              : `${item.display}: update check failed`,
          ),
      },
      AddonManager.UPDATE_WHEN_USER_REQUESTED,
    );
  });
}

/**
 * `shift+p`: allow or forbid private windows, as about:addons' radio does: the permission,
 * then a reload of an active add-on so it takes effect.
 * @param {string} id
 * @returns {Promise<string | null>}
 */
export async function togglePrivateAccess(id) {
  const found = await listed(id);
  if (!found) return ADDON_GONE;
  const { addon, item } = found;
  if (!can(addon, "PERM_CAN_CHANGE_PRIVATEBROWSING_ACCESS")) {
    return `${item.display}: private-window access cannot be changed`;
  }
  const extension = globalThis.WebExtensionPolicy.getByID(id)?.extension;
  const ExtensionPermissions = extensionPermissions();
  if (item.privateAllowed) {
    await ExtensionPermissions.remove(id, privateBrowsingPerms(), extension);
  } else {
    await ExtensionPermissions.add(id, privateBrowsingPerms(), extension);
  }
  if (addon.isActive) await addon.reload();
  return item.privateAllowed
    ? `${item.display}: not in private windows`
    : `${item.display}: runs in private windows`;
}

/**
 * Shows an add-on op's answer, if any, as the notice; a failure too.
 * @param {WindowState} s
 * @param {Promise<string | null>} op
 * @returns {Promise<void>}
 */
export function sayAddon(s, op) {
  return op.then(
    (text) => {
      if (text) s.notice.show(text);
    },
    (e) => {
      console.error("vimma: add-on", e);
      s.notice.show(`add-on: ${e?.message ?? e}`, { error: true });
    },
  );
}

/**
 * A key in the add-on picker (docs/specs/addon-manager.md): `o` and `d` close it first (a tab,
 * the y/N prompt); `x`, `shift+p` and `u` keep it open and refresh its rows; `c` gives way to
 * the command picker (openAddonCommands).
 * @param {WindowState} s
 * @param {AddonOp} op
 * @param {string} id
 */
export function addonOp(s, op, id) {
  const refresh = () => s.addonPicker.refresh().catch((e) => console.error("vimma: add-ons", e));
  switch (op) {
    case "options":
      s.addonPicker.close();
      sayAddon(s, openAddonOptions(s.win, id));
      return;
    case "remove":
      s.addonPicker.close();
      sayAddon(
        s,
        removeAddon(
          id,
          (question, yes) => s.rename.ask(question, yes),
          (said) => s.notice.show(said),
        ),
      );
      return;
    case "toggle":
      sayAddon(s, toggleAddon(id)).then(refresh);
      return;
    case "private":
      sayAddon(s, togglePrivateAccess(id)).then(refresh);
      return;
    case "update":
      s.notice.show("checking for updates…");
      sayAddon(s, checkAddonUpdate(id)).then(refresh);
      return;
    case "commands":
      // docs/specs/keyboard-logins.md behaviour 11; nothing while the feature is off.
      if (keyboardLoginsOn()) sayAddon(s, openAddonCommands(s, id));
  }
}
