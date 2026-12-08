/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The password managers the login key knows, and what `[passwords] manager` resolves to
 * (docs/specs/keyboard-logins.md, behaviours 2, 6 and 7, decisions 7, 15 and 20). The only part
 * of the extension layer that knows about logins besides host/login-ops.mjs: it turns the
 * setting into a target, and the layer runs it like any other. It also decides which frame of a
 * manager is the list it draws under the focused field (behaviour 18, decision 24), from
 * rectangles the page's process reports and that this module checks.
 */

import { denseArray, exactly, isIndex, parseRect } from "./frame-hints.ts";

/**
 * What the extension layer runs: one of the add-on's commands, or (`command: null`) its toolbar
 * button. The same shape as ui/addon-run.ts's AddonTarget.
 */
export type AddonTarget = { id: string; command: string | null };

/**
 * One manager of behaviour 6. Ids and command names only (decision 7): Vimma ships no manager's
 * code and reads nothing from a vault, so an entry can go stale but cannot do harm. `readAt` is
 * the add-on version the id and command were read from (the spec's Research, "The common
 * managers"); `fill: null` means the popup.
 */
export type LoginManager = {
  name: string;
  id: string;
  label: string;
  fill: string | null;
  readAt: string;
};

export const LOGIN_MANAGERS: readonly Readonly<LoginManager>[] = Object.freeze(
  [
    {
      name: "bitwarden",
      id: "{446900e4-71c2-419f-a6a7-df9c091e268b}",
      label: "Bitwarden",
      fill: "autofill_login",
      readAt: "2026.11.0",
    },
    {
      name: "keepassxc",
      id: "keepassxc-browser@keepassxc.org",
      label: "KeePassXC-Browser",
      fill: "fill_username_password",
      readAt: "1.10.4.1",
    },
    {
      name: "1password",
      id: "{d634138d-c276-4fc8-924b-40a0ea21d284}",
      label: "1Password",
      fill: null,
      readAt: "8.12.46.29",
    },
    {
      name: "proton-pass",
      id: "78272b6fa58f4a1abaac99321d503a20@proton.me",
      label: "Proton Pass",
      fill: null,
      readAt: "1.45.0",
    },
    {
      name: "lastpass",
      id: "support@lastpass.com",
      label: "LastPass",
      fill: null,
      readAt: "4.157.0",
    },
    {
      name: "nordpass",
      id: "nordpassStandalone@nordsecurity.com",
      label: "NordPass",
      fill: null,
      readAt: "7.13.7",
    },
    {
      name: "dashlane",
      id: "jetpack-extension@dashlane.com",
      label: "Dashlane",
      fill: null,
      readAt: "6.2649.0",
    },
    {
      name: "keeper",
      id: "KeeperFFStoreExtension@KeeperSecurityInc",
      label: "Keeper",
      fill: null,
      readAt: "18.3.1",
    },
  ].map((m) => Object.freeze(m)),
);

export const NO_LOGIN_FIELD = "no login field on this page";
export const SAVED_LOGINS_OFF = "saved logins are off ([passwords] save)";
export const SEVERAL_MANAGERS = "several password managers: set [passwords] manager in config.toml";

/** @param host the login field's host */
export function noSavedLoginText(host: string): string {
  return `no saved login for ${host}`;
}

export type LoginManagerChoice =
  | { kind: "browser" }
  | { kind: "addon"; target: AddonTarget; label?: string }
  | { kind: "refuse"; text: string };

/**
 * A table entry as a target, with a non-empty `fill_command` in place of the table's command
 * (behaviour 7). A fresh object each time, so that no caller can change the table.
 */
function entryChoice(entry: Readonly<LoginManager>, fillCommand: string): LoginManagerChoice {
  return {
    kind: "addon",
    target: { id: entry.id, command: fillCommand || entry.fill },
    label: entry.label,
  };
}

/**
 * What the login key uses for `[passwords] manager`. `"browser"` is Firefox's saved logins.
 * `"auto"` is the one enabled add-on of the table, Firefox's saved logins when there is none,
 * and a refusal when there are several, since Vimma cannot tell which vault is meant
 * (decision 15). A table name is that entry whether or not it is installed, so that the layer
 * says `<label> is not installed` rather than quietly using another store, because the user
 * named a manager. Anything
 * else is an add-on id, whose empty `fill_command` means its popup.
 *
 * The caller runs an `addon` choice with `missing: "popup"` (behaviour 7).
 * @param setting Passwords.loginManager()
 * @param enabledIds ids of the enabled add-ons the add-on picker lists
 */
export function resolveLoginManager(
  setting: { manager: string; fillCommand: string },
  enabledIds: readonly string[],
): LoginManagerChoice {
  const { manager, fillCommand } = setting;
  if (manager === "browser") return { kind: "browser" };
  if (manager === "auto") {
    const enabled = new Set(enabledIds);
    const found = LOGIN_MANAGERS.filter((m) => enabled.has(m.id));
    const [only, ...more] = found;
    if (!only) return { kind: "browser" };
    if (more.length > 0) return { kind: "refuse", text: SEVERAL_MANAGERS };
    return entryChoice(only, fillCommand);
  }
  const named = LOGIN_MANAGERS.find((m) => m.name === manager);
  if (named) return entryChoice(named, fillCommand);
  return { kind: "addon", target: { id: manager, command: fillCommand || null } };
}

/**
 * An own data property of `obj`, or undefined.
 */
function ownValue(obj: object, key: string): unknown {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  // Stryker disable next-line LogicalOperator: the caller asks only for own keys, so desc is set
  return desc && "value" in desc ? desc.value : undefined;
}

/**
 * A `Vimma:LoginField` reply from a content process, which may be compromised: null, or exactly
 * `{ kind: "username" | "password", focused: boolean }`; anything else is null. Never throws.
 * Only own data properties of a plain record count, so that no getter runs and no prototype
 * supplies a value. A structured-cloned reply holds no accessor or proxy; the check is for a
 * caller that hands in anything else. The prototype is compared by shape, not with this realm's
 * `Object.prototype`, because the reply may come from another global.
 */
export function parseLoginFieldReply(
  raw: unknown,
): { kind: "username" | "password"; focused: boolean } | null {
  try {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
    const proto = Object.getPrototypeOf(raw);
    if (proto !== null && Object.getPrototypeOf(proto) !== null) return null;
    const keys = Reflect.ownKeys(raw);
    if (keys.length !== 2 || !keys.includes("kind") || !keys.includes("focused")) return null;
    const kind = ownValue(raw, "kind");
    const focused = ownValue(raw, "focused");
    if (kind !== "username" && kind !== "password") return null;
    if (typeof focused !== "boolean") return null;
    return { kind, focused };
  } catch {
    return null;
  }
}

export type LoginListRect = { x: number; y: number; width: number; height: number };

/**
 * A manager's list is at least this wide, in CSS pixels: its icon in or beside a field (Bitwarden's
 * menu-button, about 24 pixels) is narrower, and the narrowest list read is 250 (Proton Pass's
 * dropdown.html; keyboard-logins, Research, "A manager's list in a frame").
 */
export const LOGIN_LIST_MIN_WIDTH = 96;
/**
 * A list is drawn at most this far from the field, in CSS pixels, above or below it: the managers
 * place theirs a few pixels off the field or the box around it (Proton Pass anchors to the
 * field's wrapper, which a page may pad).
 */
export const LOGIN_LIST_GAP = 48;
/**
 * A list is at most this wide, in CSS pixels, or as wide as the field and the gap on each side:
 * a bar across the page (a manager's save prompt or notification bar) is wider, and the widest
 * list read is far narrower.
 */
export const LOGIN_LIST_MAX_WIDTH = 640;
/** A list may overlap the field's edge by this much, in CSS pixels, and still be under it. */
const LOGIN_LIST_OVERLAP = 4;
/** Most frames one document reports for the login key: far past the managers' one or two. */
export const LOGIN_LIST_MAX_FRAMES = 16;

/**
 * Whether a manager's frame at `frame` is the list it draws for the focused field at `field`,
 * both in the same document's CSS pixels (decision 24): from LOGIN_LIST_MIN_WIDTH to
 * LOGIN_LIST_MAX_WIDTH wide, or to the field's width and LOGIN_LIST_GAP on each side when that
 * is more, starting at most LOGIN_LIST_GAP left of the field and sharing some
 * of its width, and under or over the field, overlapping its edge by at most LOGIN_LIST_OVERLAP
 * and at most LOGIN_LIST_GAP away. A frame over the field, such as the
 * manager's icon in it, is not a list: labelling it would leave the user a button to open the
 * list rather than its logins.
 */
export function isLoginList(field: LoginListRect, frame: LoginListRect): boolean {
  // A manager may size its list to a wide field (Bitwarden's menu follows the field's width).
  const widest = Math.max(LOGIN_LIST_MAX_WIDTH, field.width + 2 * LOGIN_LIST_GAP);
  if (frame.width < LOGIN_LIST_MIN_WIDTH || frame.width > widest) return false;
  if (frame.x < field.x - LOGIN_LIST_GAP) return false;
  if (
    frame.x >= field.x + field.width ||
    // Stryker disable next-line ConditionalExpression: a list starts at most LOGIN_LIST_GAP left of
    // the field and is at least LOGIN_LIST_MIN_WIDTH wide, so it always ends past the field's left
    frame.x + frame.width <= field.x
  ) {
    return false;
  }
  const bottom = field.y + field.height;
  const below = frame.y >= bottom - LOGIN_LIST_OVERLAP && frame.y - bottom <= LOGIN_LIST_GAP;
  const above =
    frame.y + frame.height <= field.y + LOGIN_LIST_OVERLAP &&
    field.y - (frame.y + frame.height) <= LOGIN_LIST_GAP;
  return below || above;
}

export type LoginListReply = {
  field: LoginListRect | null;
  frames: { id: number; rect: LoginListRect }[];
};

/**
 * A `Vimma:LoginList` reply, from a content process, which may be compromised: exactly
 * `{ field, frames }`, the field a rect or null, the frames a list of at most
 * LOGIN_LIST_MAX_FRAMES `{ id, rect }` with unique index ids, every rect exactly
 * `{ x, y, width, height }`, finite and of positive size. Anything more or else makes the whole
 * reply null, as for an extension frame's hints (frame-hints.mjs), because a reply that carries
 * a key more could carry a text of the page. A fresh copy of numbers; never throws.
 */
export function parseLoginListReply(raw: unknown): LoginListReply | null {
  try {
    const reply = exactly(raw, ["field", "frames"]);
    if (!reply) return null;
    const field = reply.field === null ? null : parseRect(reply.field);
    if (reply.field !== null && !field) return null;
    const list = denseArray(reply.frames, LOGIN_LIST_MAX_FRAMES);
    if (!list) return null;
    const frames: LoginListReply["frames"] = [];
    const ids = new Set();
    for (const item of list) {
      const f = exactly(item, ["id", "rect"]);
      if (!f || !isIndex(f.id) || ids.has(f.id)) return null;
      ids.add(f.id);
      const rect = parseRect(f.rect);
      if (!rect) return null;
      frames.push({ id: f.id as number, rect });
    }
    return { field, frames };
  } catch {
    return null;
  }
}
