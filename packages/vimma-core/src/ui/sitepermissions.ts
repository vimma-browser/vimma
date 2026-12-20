/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The site permissions picker (`:site`, docs/specs/site-permissions.md): a row's text, what a key
 * asks Firefox to do, and the heading. The host reads Firefox's SitePermissions into
 * PermissionRecords and applies a plan through it; nothing here knows Firefox.
 */

/** nsIPermissionManager's action constants, which SitePermissions uses as states. */
export const PERMISSION_STATE = Object.freeze({ UNKNOWN: 0, ALLOW: 1, BLOCK: 2, PROMPT: 3 });

/** What the host reads from SitePermissions for one permission of the current site. */
export type PermissionRecord = {
  /** SitePermissions id: "camera", "geo", "popup", ... */
  id: string;
  /** Firefox's label for it */
  label: string;
  /** the state in effect for the site */
  state: number;
  /** Firefox's label for that state */
  stateLabel: string;
  /** the states Firefox offers for it, in its order */
  states: readonly number[];
  /** the site has its own setting (not the default) */
  set: boolean;
  scope: "persistent" | "session" | "temporary" | "policy" | "global";
  /** a policy or a locked pref decides it */
  locked: boolean;
};
export type PermissionItem = {
  kind: "permission";
  permissionId: string;
  /** the label */
  display: string;
  /** the state, how long it lasts, whether it can change */
  detail: string;
  set: boolean;
  /** never */
  active: boolean;
};
export type PermissionOp = "allow" | "block" | "reset" | "next";
export type PermissionPlan =
  { type: "set"; state: number } | { type: "remove" } | { type: "refuse"; text: string };

const SCOPE_WORDS: Readonly<Record<PermissionRecord["scope"], string[]>> = Object.freeze({
  persistent: [],
  temporary: ["temporary"],
  session: ["this session"],
  policy: ["set by policy"],
  global: ["temporary"],
});

function detail(r: PermissionRecord) {
  const words = [r.stateLabel, ...(r.set ? SCOPE_WORDS[r.scope] : ["default"])];
  if (r.locked && r.scope !== "policy") words.push("locked");
  return words.join(" · ");
}

/** The picker's rows, by Firefox's label, then id. */
export function permissionItems(records: readonly PermissionRecord[]): PermissionItem[] {
  return [...records]
    .sort((a, b) => a.label.localeCompare(b.label) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((r): PermissionItem =>
      Object.freeze({
        kind: "permission",
        permissionId: r.id,
        display: r.label,
        detail: detail(r),
        set: r.set,
        active: false,
      }),
    );
}

/**
 * What a key asks for one permission. A locked row refuses every key; allow and block only when
 * Firefox offers that state for the permission; next steps through Firefox's own state order.
 */
export function permissionPlan(r: PermissionRecord, op: PermissionOp): PermissionPlan {
  const refuse = (text: string): PermissionPlan => ({ type: "refuse", text });
  if (r.locked)
    return refuse(`${r.label} ${r.scope === "policy" ? "is set by policy" : "is locked"}`);
  switch (op) {
    case "allow":
    case "block": {
      const state = op === "allow" ? PERMISSION_STATE.ALLOW : PERMISSION_STATE.BLOCK;
      if (!r.states.includes(state)) return refuse(`${r.label} cannot be set to ${op}`);
      return { type: "set", state };
    }
    case "reset":
      return r.set ? { type: "remove" } : refuse(`${r.label} is already the default`);
    case "next": {
      if (r.states.length === 0) return refuse(`${r.label} cannot be changed`);
      const i = r.states.indexOf(r.state);
      return { type: "set", state: r.states[(i + 1) % r.states.length]! };
    }
  }
}

/** The picker's heading. */
export function permissionTitle({ site, isPrivate }: { site: string; isPrivate: boolean }) {
  const title = `Site permissions · ${site}`;
  return isPrivate ? `${title} · private: until the private workspace closes` : title;
}
