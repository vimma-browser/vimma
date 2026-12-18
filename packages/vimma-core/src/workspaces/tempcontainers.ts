/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Temporary containers (docs/specs/temporary-containers.md): a tab, or the tabs its page opens,
 * in a container of its own inside a workspace, deleted with its site data when its last tab
 * closes. Pure rules only (decision 11): the map from container to workspace, the refusals,
 * which recorded containers may be deleted, the startup cleanup plan, and the markers' text and
 * numbers (decision 16). The host owns ContextualIdentityService, the tabs and the file
 * (workspaces/WorkspaceStore.sys.mts).
 */

import type { Identity } from "./workspacedefs.ts";

/**
 * A temporary container Vimma made: its id, the name Vimma gave it, and the workspace it was
 * opened in (decision 3). The file records only the id and the name (decision 5).
 */
export type TemporaryRecord = { userContextId: number; name: string; workspace: string };
export type RecordedTemporary = { userContextId: number; name: string };

export type TemporaryRefusal = "agent-workspace" | "private-workspace" | "move-temporary";

export const TEMPORARY_REFUSALS: Readonly<Record<TemporaryRefusal, string>> = Object.freeze({
  "agent-workspace": "no temporary containers in the agent workspace",
  "private-workspace": "the private workspace is discarded when it closes already",
  "move-temporary": "a temporary tab stays in its workspace: open it again with :tmp there",
});

/**
 * The start of every name Vimma gives a temporary container. The token after it makes each
 * name its own, so that a recorded id whose container now has another name (reused after a
 * `containers.json` reset, or renamed in Settings) is told apart and kept (decision 5).
 */
const NAME_PREFIX = "vimma temporary ";
const NAME = /^vimma temporary [0-9a-f]+$/;

/** Firefox's colour and icon for the container (Settings → Containers shows them). */
export const TEMPORARY_LOOKS = Object.freeze({ color: "toolbar", icon: "fence" });

/**
 * The name of a new temporary container.
 * @param token lower-case hex, unique enough not to repeat (a uuid's digits)
 */
export function temporaryName(token: string): string {
  if (!/^[0-9a-f]+$/.test(token)) throw new Error("a temporary container's token is hex");
  return `${NAME_PREFIX}${token}`;
}

/**
 * Why a temporary container cannot be opened here (behaviour 8, decision 7), or null.
 */
export function temporaryRefusal({
  privateWindow,
  agentWorkspace,
}: {
  privateWindow: boolean;
  agentWorkspace: boolean;
}): TemporaryRefusal | null {
  if (privateWindow) return "private-workspace";
  if (agentWorkspace) return "agent-workspace";
  return null;
}

/**
 * Where `:tmp <word>` puts a temporary pane: `vertical` / `horizontal` split as `:vsplit` /
 * `:split` do (behaviour 2), `new` along the longer side as `ctrl+b enter` does (decision 14).
 */
export type TemporaryPane = "vertical" | "horizontal" | "new";

/** `:tmp`'s words for a pane (behaviour 2, decision 14), and where each puts it. */
const SPLIT_WORDS = Object.freeze<Record<string, TemporaryPane>>({
  pane: "new",
  vsplit: "vertical",
  vs: "vertical",
  split: "horizontal",
  sp: "horizontal",
});

/** The pane words `:tmp ` completes, the long forms (behaviour 2, decision 14). */
export const TEMPORARY_SPLIT_WORDS = Object.freeze(["pane", "vsplit", "split"]);

/**
 * The pane `:tmp <text>` asks for (behaviour 2, decisions 9 and 14): `vertical` for `vsplit` /
 * `vs`, `horizontal` for `split` / `sp`, `new` for `pane`, or null when the text is a page to
 * open in a new tab. Only the whole word counts, so `:tmp split screen` still searches for those
 * words.
 */
export function temporarySplit(text: string): TemporaryPane | null {
  const word = text.trim();
  return Object.hasOwn(SPLIT_WORDS, word) ? SPLIT_WORDS[word]! : null;
}

/**
 * The workspace a temporary container's tabs belong to (decision 3), or undefined when
 * `userContextId` is not a recorded temporary container.
 */
export function temporaryWorkspaceOf(
  records: readonly TemporaryRecord[],
  userContextId: number,
): string | undefined {
  return records.find((r) => r.userContextId === userContextId)?.workspace;
}

/**
 * `records` with `record` in it, replacing one of the same id.
 */
export function withTemporary(
  records: readonly TemporaryRecord[],
  record: TemporaryRecord,
): TemporaryRecord[] {
  return [...records.filter((r) => r.userContextId !== record.userContextId), record];
}

/**
 * `records` without container `userContextId`; the same array when it was not there.
 */
export function withoutTemporary(
  records: readonly TemporaryRecord[],
  userContextId: number,
): readonly TemporaryRecord[] {
  if (!records.some((r) => r.userContextId === userContextId)) return records;
  return records.filter((r) => r.userContextId !== userContextId);
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  // Stryker disable next-line ConditionalExpression: the file is parsed JSON, and a JSON value that is no object has no fields
  typeof v === "object" && v !== null && !Array.isArray(v);

const positive = (id: unknown): id is number => Number.isInteger(id) && (id as number) > 0;

/**
 * The temporary containers vimma-workspaces.json records (decision 5). Lenient: the list only
 * names containers to delete, and each is checked against its live identity first
 * (canRemoveTemporary), so an entry that is not a positive id with one of Vimma's names is
 * dropped rather than failing the file.
 * @param file the parsed file
 */
export function readTemporaryRecords(file: unknown): RecordedTemporary[] {
  if (!isObject(file) || !Array.isArray(file.temporary)) return [];
  const out: RecordedTemporary[] = [];
  for (const entry of file.temporary) {
    if (!isObject(entry)) continue;
    const { userContextId, name } = entry;
    if (!positive(userContextId) || typeof name !== "string" || !NAME.test(name)) continue;
    out.push({ userContextId, name });
  }
  return out;
}

/**
 * Whether Vimma may delete recorded container `record` (docs/security W-invariants): its live
 * identity has the same id and still the name Vimma gave it, that name is one Vimma gives, and
 * no workspace owns the id. Never 0, the default container.
 * @param identity the live public identity of that id, if any
 * @param workspaceContainers every workspace's container
 */
export function canRemoveTemporary(
  record: RecordedTemporary,
  identity: Identity | undefined,
  workspaceContainers: readonly (number | null)[],
): boolean {
  return (
    positive(record.userContextId) &&
    NAME.test(record.name) &&
    identity?.userContextId === record.userContextId &&
    identity.name === record.name &&
    !workspaceContainers.includes(record.userContextId)
  );
}

/**
 * The startup cleanup (decisions 5 and 18): every recorded container a crash or a quit left is
 * deleted when canRemoveTemporary allows it; the others (renamed, reused, a workspace's) are
 * kept with their data. Either way the record is dropped. Ids gone already are in neither list.
 * @param identities ContextualIdentityService.getPublicIdentities()
 */
export function planTemporaryCleanup(
  records: readonly RecordedTemporary[],
  identities: readonly Identity[],
  workspaceContainers: readonly (number | null)[],
): { remove: number[]; kept: number[] } {
  const byId = new Map(identities.map((i) => [i.userContextId, i]));
  const plan: { remove: number[]; kept: number[] } = { remove: [], kept: [] };
  for (const r of records) {
    const identity = byId.get(r.userContextId);
    if (!identity) continue;
    if (canRemoveTemporary(r, identity, workspaceContainers)) plan.remove.push(r.userContextId);
    else plan.kept.push(r.userContextId);
  }
  return plan;
}

/**
 * The status bar's glyph before a temporary tab's marker (decision 16): `◇` echoes the private
 * workspace's `◆` without claiming to be it.
 */
export const TEMPORARY_GLYPH = "◇";

/**
 * The markers' colour (decision 16): a theme token no workspace colour, the private workspace
 * nor the default accent uses. Many palettes give bright green the same value as green (a
 * workspace colour, the panel's mark gutter) and split 8's stripe uses it too, so the colour can
 * match those on screen: the text is what tells a temporary tab apart.
 */
export const TEMPORARY_COLOR_TOKEN = "--vimma-text-bright-green";

/**
 * A temporary tab's marker in the tab line and the side panel, `tmp1` (decision 16).
 * @param n its container's number in the window (numberTemporary)
 */
export function temporaryMarker(n: number) {
  return `tmp${n}`;
}

/**
 * The workspace picker's count of temporary tabs, `2 temporary` (behaviour 4).
 */
export function temporaryCountText(n: number) {
  return `${n} temporary`;
}

/**
 * The numbers of a window's temporary containers (decision 16): a container keeps its number
 * while it is open, so a marker never changes under a tab; one opened since gets the lowest
 * number no open container has, in the order the containers were made (Firefox's ids only
 * count up). A closed container's number is free again. `numbers` itself when nothing changed.
 * @param numbers userContextId → number, as last returned
 * @param open the temporary containers with a tab in the window
 */
export function numberTemporary(
  numbers: ReadonlyMap<number, number>,
  open: readonly number[],
): ReadonlyMap<number, number> {
  const live = new Set(open);
  const kept = [...numbers].filter(([id]) => live.has(id));
  const fresh = [...live].filter((id) => !numbers.has(id)).sort((a, b) => a - b);
  if (!fresh.length && kept.length === numbers.size) return numbers;
  const next = new Map(kept);
  const used = new Set(next.values());
  let n = 1;
  for (const id of fresh) {
    while (used.has(n)) n++;
    next.set(id, n);
    used.add(n);
  }
  return next;
}
