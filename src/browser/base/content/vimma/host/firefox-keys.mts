/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Firefox's own shortcuts that overlap Vimma's keys, off (spec: docs/specs/key-handling-batch.md
// § 1, docs/specs/firefox-keys.md decision 2). No patch: the `<key>` elements of every keyset of
// the window (#mainKeyset, the DevTools' #devtoolsKeyset, the conditional ones) get
// `disabled="true"`, which dom/events/GlobalKeyListener.cpp reads at key time (CanHandle →
// KeyElementIsDisabled), so a disabled shortcut neither runs nor is reserved: the page gets the
// chord. Core firefox-keys.ts decides which, from the platform's inventory (macOS has its own);
// this reads the elements and writes the attribute. On macOS the menu items of those keys also
// lose their `key` (docs/specs/macos-build.md decision 22): the native menu bar copies a menu
// item's chord from the `<key>` it names without reading `disabled`
// (widget/cocoa/nsMenuItemX.mm, SetKeyEquiv), so the item would still run on that chord.

import {
  firefoxShortcuts,
  planFirefoxKeys,
  planMenuKeys,
  xulKeyChord,
} from "../core/firefox-keys.mjs";

import type { FirefoxKeySetting } from "../core/config.mjs";

/** Firefox's own keyset: a window without it (not a browser window) is left alone. */
const KEYSET_ID = "mainKeyset";
/** Marks a key we disabled, so we only ever re-enable our own. */
const MARK = "vimma-disabled";
/** Attributes whose change can change a key's chord or undo our `disabled`. */
const WATCHED = ["key", "keycode", "modifiers", "disabled"];
/** On a menu item (macOS): the `<key>` id we took off it, to give back. */
const MENU_MARK = "vimma-key";
/** The menu bar, where DevTools and others add menu items with keys after startup. */
const MENUBAR_ID = "main-menubar";

const lazy = {} as Lazy<"AppConstants">;
ChromeUtils.defineESModuleGetters(lazy, {
  AppConstants: "resource://gre/modules/AppConstants.sys.mjs",
});

export const DEFAULT_FIREFOX_KEYS: FirefoxKeySetting = Object.freeze({
  disable: "all" as "all",
  enable: [],
});

/** One `<key>` as about:vimma lists it. */
type FirefoxKeyRow = { chord: string; id: string; command: string };
type FirefoxOnRow = { chord: string; id: string; label: string };

export class FirefoxKeys {
  declare win: BrowserWindow;
  declare setting: FirefoxKeySetting;
  /**
   * Chords Vimma binds: their Firefox keys are off. A function is called at the first apply(),
   * once the document has loaded, so that a keymap given before that is the only one read.
   */
  declare bound: ReadonlySet<string> | (() => ReadonlySet<string>);
  /** Chords of the setting that no key has. */
  declare unmatched: string[];
  declare observer: MutationObserver | null;
  /** Set by destroy(): a late DOMContentLoaded must not start it again. */
  declare destroyed: boolean;

  /**
   * @param win a browser window
   * @param bound the chords Vimma binds (core boundChords), or a function that gives them
   */
  constructor(
    win: BrowserWindow,
    setting: FirefoxKeySetting,
    bound: ReadonlySet<string> | (() => ReadonlySet<string>) = new Set(),
  ) {
    this.win = win;
    this.setting = setting;
    this.bound = bound;
    this.unmatched = [];
    this.observer = null;
    this.destroyed = false;
  }

  get mac() {
    return lazy.AppConstants.platform === "macosx";
  }

  /** The window's main keyset, or null (a window without Firefox's keys). */
  get keyset() {
    return this.win.document.getElementById(KEYSET_ID);
  }

  /** Every keyset of the window: DevTools and others add theirs after startup. */
  keysets() {
    return [...this.win.document.querySelectorAll("keyset")] as Element[];
  }

  /**
   * Applies the setting now and again whenever Fluent or Firefox changes a key. VimmaHost starts
   * in browser.xhtml's <head>, before the keyset is parsed: then it waits for the document.
   */
  init() {
    if (this.win.document.readyState === "loading") {
      this.win.addEventListener("DOMContentLoaded", () => this.init(), { once: true });
      return;
    }
    const keyset = this.keyset;
    if (!keyset || this.observer || this.destroyed) return;
    this.apply();
    const { MutationObserver } = this.win as unknown as typeof globalThis;
    const observer = new MutationObserver((records) => {
      // A keyset added (DevTools hook their keys in late) or re-inserted: watch it too.
      const keysetMoved = records.some(
        (r) =>
          r.type === "childList" &&
          [...r.addedNodes, ...r.removedNodes].some((n) => (n as Element).localName === "keyset"),
      );
      if (keysetMoved) this.watch(observer);
      // Our own writes come back as records too; apply() writes only what differs, so this ends.
      // The body and the root report every child they gain: only a keyset there matters.
      const { body, documentElement } = this.win.document;
      const menubar = this.menubar;
      const keyChange = records.some((r) =>
        menubar?.contains(r.target)
          ? isMenuKeyRecord(r)
          : r.target !== body &&
            r.target !== documentElement &&
            (r.type === "childList" || r.attributeName !== MARK),
      );
      if (keysetMoved || keyChange) this.apply();
    });
    this.observer = observer;
    this.watch(observer);
  }

  /** Watches every keyset's keys, and where keysets are added (the body, the root element). */
  watch(observer: MutationObserver) {
    const doc = this.win.document;
    for (const parent of [doc.body, doc.documentElement]) {
      if (parent) observer.observe(parent, { childList: true });
    }
    for (const keyset of this.keysets()) {
      observer.observe(keyset, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: [...WATCHED, MARK],
      });
    }
    // Only the menu bar's items run their chord when the menu is closed; a context menu's item
    // added later is caught at the next apply().
    const menubar = this.menubar;
    if (menubar) {
      observer.observe(menubar, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["key"],
      });
    }
  }

  /** The window's menu bar on macOS, or null (elsewhere its items' keys only draw text). */
  get menubar() {
    return this.mac ? this.win.document.getElementById(MENUBAR_ID) : null;
  }

  /** @param bound absent keeps the current one */
  set(setting: FirefoxKeySetting, bound?: ReadonlySet<string>) {
    this.setting = setting;
    if (bound) this.bound = bound;
    this.apply();
  }

  /** Every `<key>` of the window's keysets with its chord, as the plan reads them. */
  keys() {
    const els =
      // Add-on shortcuts are the add-on's, set in about:addons; ExtensionShortcuts.sys.mjs gives
      // each add-on a keyset with the id ext-keyset-id-<add-on id>.
      (
        this.keyset
          ? [...this.win.document.querySelectorAll('keyset:not([id^="ext-keyset-id-"]) key')]
          : []
      ) as Element[];
    return els.map((el) => ({
      el,
      chord: xulKeyChord(
        {
          key: el.getAttribute("key"),
          keycode: el.getAttribute("keycode"),
          modifiers: el.getAttribute("modifiers"),
        },
        { mac: this.mac },
      ),
      internal: el.getAttribute("internal") === "true",
      // Firefox's own disabled keys (key_exitFullScreen until full screen) are not ours to list.
      firefoxOff: el.getAttribute("disabled") === "true" && !el.hasAttribute(MARK),
    }));
  }

  /** Disables the keys the setting turns off; re-enables ours that it no longer turns off. */
  apply() {
    if (typeof this.bound === "function") this.bound = this.bound();
    const keys = this.keys();
    const plan = planFirefoxKeys(
      keys.filter((k) => !k.firefoxOff),
      this.setting,
      { bound: this.bound, mac: this.mac },
    );
    const off = new Set(plan.off.map((k) => k.el));
    for (const { el } of keys) {
      if (off.has(el)) {
        if (!el.hasAttribute(MARK)) el.setAttribute(MARK, "true");
        if (el.getAttribute("disabled") !== "true") el.setAttribute("disabled", "true");
      } else if (el.hasAttribute(MARK)) {
        el.removeAttribute(MARK);
        el.removeAttribute("disabled");
      }
    }
    this.unmatched = plan.unmatched;
    if (this.mac) {
      this.applyMenus(new Set(keys.filter((k) => k.el.hasAttribute(MARK)).map((k) => k.el.id)));
    }
  }

  /**
   * macOS: takes the `key` off every menu item that names a key in `off`, remembered in
   * MENU_MARK, and gives it back to the others (core planMenuKeys). nsMenuItemX observes the
   * attribute and clears or sets the native key equivalent; the item still runs from a click.
   * @param off ids of the `<key>` elements we turned off
   */
  applyMenus(off: ReadonlySet<string>) {
    const items = [
      ...this.win.document.querySelectorAll(`menuitem[key], menuitem[${MENU_MARK}]`),
    ].map((el) => ({ el, key: el.getAttribute("key"), stripped: el.getAttribute(MENU_MARK) }));
    for (const { item, key, stripped } of planMenuKeys(items, off)) {
      if (key) item.el.setAttribute("key", key);
      else item.el.removeAttribute("key");
      if (stripped) item.el.setAttribute(MENU_MARK, stripped);
      else item.el.removeAttribute(MENU_MARK);
    }
  }

  /**
   * What about:vimma and the help overlay show: the keys `[firefox] enable` keeps on, each with
   * what it does (the inventory's words, else its command); the keys off, in keyset order; and
   * the chords of the setting that match none.
   */
  status(): { on: FirefoxOnRow[]; off: FirefoxKeyRow[]; unmatched: string[] } {
    const keys = this.keys();
    const off = keys
      .filter((k) => k.el.hasAttribute(MARK))
      .map((k) => ({
        chord: k.chord as string,
        id: k.el.id,
        command: k.el.getAttribute("command") ?? "",
      }));
    const enabled = new Set(this.setting.enable);
    const on = keys
      .filter((k) => k.chord && enabled.has(k.chord) && !k.firefoxOff && !k.internal)
      .map((k) => {
        const chord = k.chord as string;
        const row = firefoxShortcuts({ mac: this.mac }).find(
          (r) => r.chord === chord && r.id === k.el.id,
        );
        const label = row?.does ?? k.el.getAttribute("command") ?? k.el.id;
        return { chord, id: k.el.id, label };
      });
    return { on, off, unmatched: [...this.unmatched] };
  }

  /**
   * Whether `chord` runs a Firefox shortcut now (not one we turned off), so a text-field key
   * on the same chord gives way to it.
   * @param chord canonical
   */
  fires(chord: string) {
    return this.keys().some(
      (k) => k.chord === chord && !k.internal && k.el.getAttribute("disabled") !== "true",
    );
  }

  /** Stops watching and gives Firefox its keys back (VimmaHost.uninit). */
  destroy() {
    this.observer?.disconnect();
    this.observer = null;
    this.destroyed = true;
    for (const { el } of this.keys()) {
      if (!el.hasAttribute(MARK)) continue;
      el.removeAttribute(MARK);
      el.removeAttribute("disabled");
    }
    if (this.mac) this.applyMenus(new Set());
  }
}

/**
 * Whether a menu bar mutation can change which menu items name a key: a `key` set or removed,
 * or a menu item with one added. Menus that fill on opening (History, Bookmarks) add many items
 * without keys, and those need no apply().
 */
function isMenuKeyRecord(r: MutationRecord) {
  if (r.type === "attributes") return true;
  return [...r.addedNodes].some((n) => {
    const el = n as Element;
    return el.nodeType === 1 && (el.hasAttribute("key") || !!el.querySelector("menuitem[key]"));
  });
}
