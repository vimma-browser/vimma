/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The agent role's page commands (docs/specs/vimma-mcp.md, decision 4): list, read, open and
// close tabs of the agent workspace, run Vimma's own page keys in one (docs/specs/mcp-drive.md,
// `agent-keys`), show one to the user (`agent-show`), run a bookmarklet, list one's buttons,
// fields and links with labels (docs/specs/mcp-forms.md, `agent-elements`), click one by its
// label (`agent-activate`), send one a key (`agent-press`), hover one (`agent-hover`), fill fields by their labels
// (`agent-fill`), take a screenshot of one (`agent-screenshot`) and read its script errors and
// failed requests (`agent-console`). agent-commands.mts runs them (runAgentCommand) and lends them
// its question (`ask`, lendPageCommands); after the yes the tab and URL must still be the ones
// asked about, or nothing happens (vimma-mcp decision 19, agent-tabs.mts's stillAsAsked, called by
// each handler here).

import {
  ACT_RATE,
  BOOKMARKLET_RATE,
  CallRate,
  CONSOLE_RATE,
  ELEMENTS_RATE,
  KEYS_RATE,
  LOAD_RATE,
  LoadRate,
  OPEN_RATE,
  OpenRate,
  SCREENSHOT_RATE,
  SHOW_RATE,
  WAIT_RATE,
  INSPECT_RATE,
  isBuiltinConn,
  wrapUntrusted,
} from "../core/agent.mjs";
import {
  ListedSites,
  agentMatchNone,
  actDetail,
  doubleRefusal,
  fillDetail,
  pressDetail,
  filterAgentElements,
  labelRefusal,
} from "../core/agent-act.mjs";
import { inspectElementText } from "../core/agent-inspect.mjs";
import { LoginGuard } from "../host/login-guard.mjs";
import {
  AGENT_PAGE_URL_MAX,
  agentUrl,
  markdownInPageLinks,
  markdownWithoutUserinfo,
  parseAgentKeys,
  scrollToLabelStep,
  shownKeys,
} from "../core/agent-keys.mjs";
import { redactCut, redactUrl } from "../core/agent-redact.mjs";
import { actingName, fillFits, shownNotice } from "../core/agent-prompt.mjs";
import { MAX_LINE_LENGTH, MAX_READ_CHARS } from "../core/control.mjs";
import { ELEMENT_REPLY_CAPS } from "../core/agent-element.mjs";
import { AGENT_WAITS } from "../core/agent-wait.mjs";
import { PAGE_PARTS, readPart } from "../core/page-parts.mjs";
import { AGENTS_OFF, AGENT_NOT_BOOKMARKLET, bookmarkletDecision } from "../core/bookmarks.mjs";
import { AgentActors } from "../actors/AgentActors.sys.mjs";
import { VimmaActors } from "../actors/VimmaActors.sys.mjs";
import { AgentUi } from "../host/agent-ui.mjs";
import {
  bookmarkletPage,
  bookmarkletsNamed,
  bookmarkletsSetting,
  fetchBookmark,
  runBookmarklet,
} from "../host/bookmark-ops.mjs";
import { McpHost } from "../host/mcp-ops.mjs";
import { HoverOps } from "../host/hover-ops.mjs";
import { VimmaHost } from "../host/VimmaHost.sys.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { AgentAct } from "./AgentAct.sys.mjs";
import { AgentConsole } from "./AgentConsole.sys.mjs";
import { AgentDownloads } from "./AgentDownloads.sys.mjs";
import {
  SAVE_TOOL,
  SCREENSHOT_SAVE_TYPE,
  screenshotSavedLine,
  screenshotSaveWhat,
} from "../core/agent-save.mjs";
import { downloadSavedNotice } from "../core/agent-downloads.mjs";
import { AgentDrive } from "./AgentDrive.sys.mjs";
import { AgentSiteNotes } from "../services/AgentSiteNotes.sys.mjs";
import { AgentGate } from "../host/AgentGate.sys.mjs";
import { AgentHandoff } from "../host/agent-handoff.mjs";
import { HANDED_TAB, payRefusal, secretRefusal } from "../core/agent-handoff.mjs";
import { MAX_TABS, NOT_YOUR_TAB, tabCapRefusal } from "../core/agent-owners.mjs";
import { AgentTabMarks } from "../host/agent-marks.mjs";
import { AgentShot } from "./AgentShot.sys.mjs";
import type { ShotCrop } from "./AgentShot.sys.mjs";
import { AgentError, AgentStepAnswer, denied } from "./agent-errors.mjs";
import {
  agentPrincipal,
  agentTabs,
  agentUri,
  agentWorkspace,
  claimMainTab,
  describeTab,
  findAgentTab,
  idleTab,
  isAgentTab,
  isOwnTab,
  loadingInto,
  mainTabOf,
  normalWindows,
  opened as openedTab,
  ownTabs,
  sameAgentWorkspace,
  siteOfTab,
  stillAsAsked,
  tabId,
  tabTitle,
  tabUrl,
  used as usedTab,
} from "./agent-tabs.mjs";
import { cut, fieldOf, firstActing, jsonBytes, payStep, unmarked, wf } from "./agent-steps.mjs";
import {
  LOAD_TIMEOUT_MS,
  answered,
  docOf,
  notLoading,
  raisePriority,
  watchLoads,
  within,
} from "./agent-waits.mjs";
import { AGENT_WAIT_FOR, waitEnd, watchChanges } from "../core/agent-wait.mjs";
import type { ChangeLine, LineReply, WaitEnd, WaitLook } from "../core/agent-wait.mjs";
import { RedirectGuard, siteOfHost, siteOfUrl } from "./agent-sites.mjs";
import type { ConnId, LogOutcome } from "../core/agent.mjs";
import type { GateWhat } from "../host/AgentGate.sys.mjs";
import type { AgentArgs } from "../core/control.mjs";
import type { OffscreenCount } from "../core/hints.mjs";
import type { HintTarget } from "../actors/VimmaActors.sys.mjs";
import type { AgentWorkspace, Tab, Win } from "./agent-tabs.mjs";
import type { AgentMatch } from "../core/agent-act.mjs";
import {
  allowanceKey,
  isConsequential,
  secretSend,
  mayAllowHere,
  withOtherFrames,
} from "../core/agent-checkpoint.mjs";
import type { AgentConn, PageLent } from "./agent-commands.mjs";

type LazyName = "BrowserWindowTracker" | "clearTimeout" | "setTimeout";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

// What agent-commands.mts lends these commands: its question, `ask`, and the helpers around
// it. lendPageCommands sets them when that module loads, before any command can run, so that this
// module imports nothing from agent-commands.mts at run time and the two load in one order.
let ask: PageLent["ask"];
let askAddress: PageLent["askAddress"];
let granted: PageLent["granted"];
let isTaskSite: PageLent["isTaskSite"];

/**
 * Whether a send runs under the grant as any step does (docs/specs/agent-one-question.md
 * behaviour 3, decision 5): in the mode `start`, a form with text or personal details and a
 * script's send of typed text, unless the form goes to one of the user's own hosts the task has
 * not used, which asks as before (behaviour 12). A payment and a secret were refused before this
 * (behaviours 5 and 6), and the child refuses a secret entered since (M116).
 * @param action  the form's destination, or null for a script's send
 */
function sendRunsUnderGrant(conn: ConnId, action: string | null): boolean {
  if (McpHost.askMode !== "start") return false;
  if (action === null) return true;
  const site = siteOfUrl(action);
  return !site || isTaskSite(conn, site);
}
let rateDenied: PageLent["rateDenied"];
let AgentTabOwners: PageLent["AgentTabOwners"];

let borrowed = false;
/** Called once, by agent-commands.mts; a second call would replace the question, so it throws. */
export function lendPageCommands(lent: PageLent) {
  if (borrowed) throw new Error("lendPageCommands was called again");
  borrowed = true;
  ({ ask, askAddress, granted, isTaskSite, rateDenied, AgentTabOwners } = lent);
}

/**
 * A screenshot saved with `save_as` (agent-browser-parity P19; security.md M106), once the image
 * is made: written as a vimma_save file is (AgentDownloads.writeSave) to the agent download
 * folder, checked now (M12), under the connection's grant, and without one after a question
 * each time with y and n only (agent-one-question row 26; core's COVERED_UNDER_GRANT), showing
 * the page's site, the name Vimma will use, the size in bytes and pixels and the folder.
 * `:mcp request` has no text to show for it. The agent gets one line with the name used, or a
 * refusal; nothing of the image either way. The save was counted (AgentDownloads.takeSave)
 * before the screenshot was asked.
 * @param shot  the PNG's bytes, its size in pixels and the site of the page it shows
 */
async function saveScreenshot(
  conn: ConnId,
  state: AgentConn,
  rid: number | undefined,
  name: string,
  shot: { png: Uint8Array; width: number; height: number; site: string; part?: string },
): Promise<string> {
  const folder = await AgentDownloads.saveFolderOrRefuse(conn, name);
  const shownName = await AgentDownloads.freeSaveName(folder.dir, name);
  const what = screenshotSaveWhat({
    name: shownName,
    bytes: shot.png.length,
    width: shot.width,
    height: shot.height,
    dir: folder.shown,
    screenshotOf: shot.site,
    ...(shot.part ? { part: shot.part } : {}),
  });
  try {
    await ask(conn, "agent-save", what, state, rid, { always: true });
  } catch (e) {
    // The screenshot was allowed and taken; the file is what was refused.
    if (e instanceof AgentError && e.reason === "user") {
      throw new AgentError(
        "failed",
        "the user declined to save the screenshot: save it again only if they ask you to",
      );
    }
    if (e instanceof AgentError && e.code === "denied") {
      throw new AgentError(
        "failed",
        `the screenshot was not saved (${e.message}): ask the user before you save it again`,
      );
    }
    throw e;
  }
  let written;
  try {
    written = await AgentDownloads.writeSave(
      { name, data: shot.png, bytes: shot.png.length, type: SCREENSHOT_SAVE_TYPE },
      {
        dir: folder.dir,
      },
    );
  } catch (e) {
    if (!(e instanceof AgentDownloads.SaveRefused)) throw e;
    AgentGate.note(conn, SAVE_TOOL, what, "stopped", "not saved");
    AgentGate.notify(`deleted "${shownName}": ${e.message}`);
    throw new AgentError(
      "failed",
      `the screenshot was not saved (${e.message}): ask the user before you save it again`,
    );
  }
  AgentGate.notify(
    downloadSavedNotice({ name: written.saved, dir: folder.shown, scan: written.scan }),
    // agent-one-question decision 20: a file saved and scanned is routine; a scan that
    // failed or was partial is said.
    { routine: written.scan === "clean" || written.scan === "none" },
  );
  return screenshotSavedLine({
    name: written.saved,
    bytes: shot.png.length,
    width: shot.width,
    height: shot.height,
    dir: folder.shown,
  });
}

/** How long the extractor may take on a loaded page: a hostile page must not hold a read. */
const EXTRACT_TIMEOUT_MS = 30000;
/** How long a read waits for the page's outline (lean-page-reading Design 3) before going on. */
const OUTLINE_TIMEOUT_MS = 5000;
/** Room in the 1 MiB reply line for everything but the text (protocol, decision 4). */
const REPLY_OVERHEAD = 64 * 1024;

const DEFAULT_MAX_READ = 200000;
/**
 * Each connection's opens of a new tab and its loads into an existing agent tab, asked or under a
 * grant, each at most `[mcp] open_per_minute` and `load_per_minute` a minute (vimma-mcp decision
 * 46): read at every call, so a changed config.toml holds from the next call.
 */
/** A payment step as AgentAct.payment found it. */
type PayFound = NonNullable<Awaited<ReturnType<typeof AgentAct.payment>>>;

/**
 * A step's action, as AgentShot.acting runs it; a step that `counts` makes the first download in
 * its tab soon after it the connection's under its grant (docs/specs/agent-one-question.md
 * behaviour 10; security.md M120).
 */
function actingStep<T>(
  conn: ConnId,
  browser: MozTabBrowser,
  counts: boolean,
  run: () => Promise<T>,
): Promise<T> {
  const step = counts ? AgentDownloads.stepped(browser, conn) : null;
  return AgentShot.acting(browser, run).finally(() => AgentDownloads.stepDone(browser, step));
}

/**
 * A payment step (docs/specs/agent-one-question.md behaviour 5, security.md M111): refused for
 * every agent, with or without a grant, before anything is asked, and its tab handed to the user
 * (behaviour 7). The refusal names the agent's own label or keys, never the page's words.
 * @returns the error to throw
 */
function refusePayment(
  conn: ConnId,
  tool: string,
  what: GateWhat,
  { tab, index }: { tab: MozTabbrowserTab; index?: number },
  pay: PayFound,
  step: { label: string } | { keys: string },
) {
  AgentHandoff.hand(conn, tab, pay, index);
  AgentGate.note(conn, tool, { ...what, pay }, "payment");
  // docs/specs/agent-site-notes.md behaviour 7: one refusal makes the site's hand-off line.
  void AgentSiteNotes.refused(tab.linkedBrowser, "hand-off", AgentAct.payDoc(pay));
  return new AgentError(
    "failed",
    payRefusal({ ...step, site: pay.site, ...(pay.top ? { top: pay.top } : {}) }),
  );
}

/**
 * A send whose form holds a password, card number, one-time code or file only the user can have
 * entered (docs/specs/agent-one-question.md behaviour 6, decision 6; security.md M116): refused
 * for every agent, with or without a grant, before anything is asked, and its tab handed to the
 * user (behaviour 7), as a payment step is. Named by the agent's own label, never the page's words.
 * @returns the error to throw
 */
function refuseSecret(
  conn: ConnId,
  tool: string,
  what: GateWhat,
  { tab, index }: { tab: MozTabbrowserTab; index?: number },
  { target, text, kind }: { target: HintTarget; text: string; kind: "secret" | "file" },
  label: string,
) {
  const where = AgentAct.stepSite(tab.linkedBrowser, target);
  AgentHandoff.hand(conn, tab, { ...where, text: wf(text), kind }, index);
  AgentGate.note(conn, tool, what, "secret");
  return new AgentError("failed", secretRefusal({ label, ...where, kind }));
}

/**
 * A call that acts in a tab handed to the user is refused until the user has been there
 * (agent-one-question behaviour 7, security.md M112): reads are not.
 */
function refuseHanded(conn: ConnId, tool: string, what: GateWhat, tab: MozTabbrowserTab) {
  if (!AgentHandoff.locked(tab)) return;
  AgentGate.note(conn, tool, what, "handed");
  throw new AgentError("failed", HANDED_TAB);
}

/**
 * docs/specs/agent-site-notes.md behaviour 4: an open's end, for the site's search line. Never
 * fails the open: a note is a hint, and the open's result is the agent's.
 */
async function noteOpen(
  browser: MozBrowser,
  opened: string,
  came: ReturnType<typeof AgentSiteNotes.before>,
) {
  try {
    await AgentSiteNotes.opened(browser, {
      opened,
      came,
      loadError: !!AgentAct.loadError(browser),
    });
  } catch (e) {
    console.error("vimma site notes:", e);
  }
}

/** What an open without a tab adds to its result (agent-one-question behaviours 15, 16). */
type OpenExtra = { idle?: true; count?: number; main?: true };

/**
 * An open of a new tab past `[mcp] max_tabs` (docs/specs/agent-one-question.md behaviour 16,
 * decision 16) is refused before anything is asked, naming the session's tabs; loading into the
 * idle tab counts, since the tab becomes the session's.
 */
function refuseTabCap(conn: ConnId, agent: AgentWorkspace, what: GateWhat) {
  const mine = ownTabs(agent, conn);
  if (mine.length < (McpHost.config?.maxTabs ?? MAX_TABS.default)) return;
  AgentGate.note(conn, "vimma_open", what, "tab-cap");
  throw new AgentError("failed", tabCapRefusal(mine.map((t) => tabId(t))));
}

/**
 * A close of a tab the session did not open (behaviour 18): refused before anything is asked,
 * whoever opened it, the user, another session or a page of either.
 */
function refuseNotOwn(conn: ConnId, what: GateWhat, tab: MozTabbrowserTab) {
  if (isOwnTab(tab, conn)) return;
  AgentGate.note(conn, "vimma_close_tab", what, "not-yours");
  throw new AgentError("failed", NOT_YOUR_TAB);
}

export const opens = new OpenRate(() => McpHost.config?.openPerMinute ?? OPEN_RATE.max);
export const loads = new LoadRate(() => McpHost.config?.loadPerMinute ?? LOAD_RATE.max);
/** Each connection's `agent-keys`: at most KEYS_RATE a minute, counted when asked (D15). */
export const keyCalls = new CallRate(KEYS_RATE);
/** Each connection's `agent-show`: at most SHOW_RATE a minute, counted when asked (D7). */
export const showCalls = new CallRate(SHOW_RATE);
/** Why `agent-bookmarklet` refuses a title that names no bookmarklet, or several (B16). */
const NOT_ONE_BOOKMARKLET =
  "no single bookmarklet has that title: check it is one you saved, and that no other " +
  "bookmarklet shares it";
/**
 * Each connection's `agent-bookmarklet`: at most BOOKMARKLET_RATE a minute, counted before the
 * bookmark is looked up (bookmarklets B16).
 */
const bookmarkletCalls = new CallRate(BOOKMARKLET_RATE);
/** Each connection's `agent-elements`: at most ELEMENTS_RATE a minute, counted when asked (F26). */
export const elementCalls = new CallRate(ELEMENTS_RATE);
/**
 * Each connection's `agent-activate`, `agent-fill` and `agent-hover`: at most ACT_RATE a minute
 * together, counted when asked (F26; docs/specs/hover.md decision 9, security.md M67).
 */
export const actCalls = new CallRate(ACT_RATE);
/** What the shared rate's refusal names. */
const ACT_CALLS = "vimma_activate, vimma_fill and vimma_hover calls";
/** Each connection's `agent-screenshot`: at most SCREENSHOT_RATE a minute, counted when asked (F21). */
export const shotCalls = new CallRate(SCREENSHOT_RATE);
/** Each connection's `agent-console`: at most CONSOLE_RATE a minute, counted when asked (F26). */
export const consoleCalls = new CallRate(CONSOLE_RATE);
/** Each connection's `agent-wait`: at most WAIT_RATE a minute, counted when asked (behaviour 10). */
export const waitCalls = new CallRate(WAIT_RATE);
/** Each connection's `agent-inspect`: at most INSPECT_RATE a minute, counted when asked (P22). */
export const inspectCalls = new CallRate(INSPECT_RATE);
/** The connections with a wait running: one at a time each. */
const waiting = new Set<ConnId>();

/**
 * One look of a wait (docs/specs/agent-browser-parity.md behaviour 10;
 * docs/specs/agent-browser-parity-2.md behaviours 8 to 10), each part bounded by
 * AGENT_WAIT_FOR.frameMs: the texts in the top document's rendered text only, as a read reads
 * it; the queries among the elements a list would show, collected once, only when a query is
 * asked, in a mode that keeps nothing (VimmaActors `probe`); the watched element's line. A label
 * is never matched, as the probe gives none. A part that did not answer is null, which ends no
 * wait (core waitEnd).
 */
async function lookOnce(
  browser: MozBrowser,
  wg: WindowGlobalParent | null,
  asked: { text?: string; query?: string; textGone?: string; queryGone?: string },
  watched: HintTarget | null,
): Promise<{ look: WaitLook; line: LineReply | null }> {
  /** A part of a look, or `fallback` once its time is up. */
  const bounded = async <T,>(work: Promise<T>, fallback: T): Promise<T> => {
    let timer: number | undefined;
    const late = new Promise<T>((resolve) => {
      timer = lazy.setTimeout(resolve, AGENT_WAIT_FOR.frameMs, fallback);
    });
    try {
      return await Promise.race([work, late]);
    } finally {
      lazy.clearTimeout(timer);
    }
  };
  const onPage = (text: string | undefined) =>
    text === undefined || !wg ? null : bounded(AgentActors.agentWaitText(wg, text), null);
  const look: WaitLook = {};
  if (asked.text !== undefined) look.text = await onPage(asked.text);
  if (asked.textGone !== undefined) look.textGone = await onPage(asked.textGone);
  if (asked.query !== undefined || asked.queryGone !== undefined) {
    const collected = await bounded<HintTarget[] | null>(
      VimmaActors.collectHints(browser, "hint.follow", {
        agent: true,
        elements: true,
        probe: true,
      }),
      null,
    );
    const items = (collected ?? []).flatMap((t) =>
      t.info ? [{ label: "", target: { info: t.info } }] : [],
    );
    const matches = (query: string | undefined) =>
      query === undefined || !collected ? null : filterAgentElements(items, { query }).length > 0;
    if (asked.query !== undefined) look.element = matches(asked.query);
    if (asked.queryGone !== undefined) look.queryGone = matches(asked.queryGone);
  }
  const line = watched ? await bounded(AgentActors.agentLine(watched), null) : null;
  return { look, line };
}
/**
 * What `agent-wait` answers (control.ts, `checkWaitResult`): the page, the condition that held
 * or null, the time waited, `absent` and `changed` where they belong, and, once a condition
 * held, the list and the read a step returns. Written out, so that the commands' result type
 * stays one a caller can narrow.
 */
type WaitResult = {
  url: string;
  title: string;
  found: WaitEnd["found"] | null;
  waited: number;
  absent?: true;
  changed?: string[];
} & Record<string, unknown>;

/**
 * Each connection's last element list of each site (agent-speed S4): what its next list of the
 * site leaves out. A connection is one conversation, so a new one gets every list in full.
 */
export const listedSites = new ListedSites();

/**
 * The built-in agent's conversations whose last element list held a widget that takes keys,
 * until AgentChat takes it after the call (docs/specs/agent-tools-core.md behaviour 6).
 */
const widgetsListed: Set<ConnId> = new Set();

/** Whether `conn`'s calls listed a widget that takes keys since the last take; clears it. */
export function takeWidgetsListed(conn: ConnId): boolean {
  return widgetsListed.delete(conn);
}
/** The longest title an `agent-elements` reply carries, in code points. */
const ELEMENTS_TITLE_MAX = 1024;
/**
 * A page's URL as a reply gives it to the agent (security.md M7, #1209): without its user name
 * and password, cut at AGENT_PAGE_URL_MAX. The tab's own URL, compared in stillAsAsked, keeps them.
 */
const pageUrl = (url: string) => wf(agentUrl(url, AGENT_PAGE_URL_MAX));
/**
 * A tab's title as a reply gives it to the agent (security.md M21, #1209): for a label Firefox
 * made of a URL, the tab's URL without its user name and password; cut at `max` code points.
 */
const pageTitle = (tab: Tab, max: number = Infinity) => wf(cut(tabTitle(tab), max).text);
/** The longest an `agent-keys` call runs after the yes (mcp-drive D15). */
const KEYS_CALL_MS = 60000;
/**
 * How long after a step with `read` starts its read's question may still wait (lean-page-reading
 * Design 13): the step's own question, its load and the extraction stay within vimma-ctl's
 * 390 s for a call's answer, so that a step that ran is never reported as unanswered.
 */
const STEP_READ_MS = 330000;

/** An agent's last element list of a page, as a screenshot draws its labels. */
type ElementLabels = NonNullable<ReturnType<typeof AgentDrive.elementLabels>>;

/**
 * The element `label` names for an image of it (agent-browser-parity behaviour 9): its box as
 * the connection's current `vimma_elements` list of the page gave it, while the page has not
 * scrolled since, its zoom and viewport size are as they were (either moves its elements
 * without a scroll), and the list is younger than AGENT_ELEMENTS.drawMs (as F20's drawn labels),
 * and while the element is in its document and rendered; else the refusal, in the one form of a
 * label that no longer works (behaviours 2 and 3).
 */
async function labelCrop(
  conn: ConnId,
  browser: MozTabBrowser,
  label: string,
  /** Set to the list whose checks the crop passed, so that its labels are the ones drawn. */
  checked: { list?: ElementLabels } = {},
): Promise<ShotCrop | string> {
  const found = AgentDrive.element(conn, browser, label);
  if ("refused" in found) return found.refused;
  const list = AgentDrive.elementLabels(conn, browser);
  checked.list = list ?? undefined;
  const now = list?.scroll ? await answered(VimmaActors.scrollPosition(browser), null) : null;
  if (!list?.scroll || !now || now.x !== list.scroll.x || now.y !== list.scroll.y) {
    return labelRefusal(label, "moved");
  }
  const view = AgentDrive.viewOf(browser);
  const was = list.view;
  if (!was || was.zoom !== view.zoom || was.width !== view.width || was.height !== view.height) {
    return labelRefusal(label, "moved");
  }
  // agent-browser-parity P14: a query's match off screen is on no image until it is scrolled in.
  if (found.target.offscreen) return labelRefusal(label, "elsewhere");
  const refused = await AgentAct.shown(found.target, label);
  return (
    refused ?? {
      label,
      rect: found.target.rect,
      scroll: now,
      // agent-browser-parity-2 behaviour 15: a region larger than its frame's viewport.
      ...(found.target.info?.clipped ? { clipped: true } : {}),
    }
  );
}

/**
 * Whether the user is using the tab of `browser` (mcp-drive D13), or a screenshot of it is
 * being taken, which the agent's own steps must not change (mcp-forms F21).
 */
const inUse = (browser: MozBrowser) => VimmaHost.inUse(browser) || AgentShot.capturing(browser);

/**
 * The site of the document of a field an agent fills (agent-task-sites T5): its principal's, so
 * that an about:srcdoc or about:blank frame counts as the site whose script reads it; the tab's
 * when the frame's principal has no host.
 */
function frameSite(target: HintTarget, tab: Tab) {
  try {
    const principal = target.wg?.documentPrincipal;
    if (principal?.isContentPrincipal && principal.host) return siteOfHost(principal.host);
  } catch {
    // no principal to read: the tab's site below
  }
  return siteOfTab(tab);
}

/**
 * What a show's or a payment's question says of `tab`'s page (agent-task-sites T7): under a
 * grant, that it is on a site the task has not used; and whether it asks for a password or a
 * payment card.
 */
async function pageFacts(
  conn: ConnId,
  tab: Tab,
): Promise<{ offTask?: true; secrets?: { password: boolean; card: boolean } }> {
  const site = siteOfTab(tab);
  const secrets = await AgentAct.secretFields(tab.linkedBrowser);
  return {
    ...(site && granted(conn) && !isTaskSite(conn, site) ? { offTask: true as true } : {}),
    ...(secrets.password || secrets.card ? { secrets } : {}),
  };
}

/**
 * The element list of `tab`'s page as `agent-elements` makes it (mcp-forms F2-F7; security.md
 * M25, M31), for that command and for a step asked with `elements` (issue #584), so both are
 * one code path. `still` runs once the list is made and throws when the tab is no longer as
 * asked (M8); only after it do the labels become the connection's (M25), and the list the
 * connection's last of the page's site, which its next list of the site leaves out the lines of
 * (agent-speed S4), unless `full`. `filters` are the list's `query` and `kinds` (builtin-agent B2).
 */
async function pageElements(
  conn: ConnId,
  tab: Tab,
  still: () => void,
  { query, kinds, hrefs, full = false }: ListOptions = {},
): Promise<
  | {
      elements: string;
      dropped: number;
      repeated?: string[];
      offscreen?: OffscreenCount;
      alike?: number;
      kept?: true;
    }
  | { refused: string }
> {
  // Where the page is scrolled before the list is made: labels are drawn on a screenshot only
  // while it has not moved since (F20).
  const scroll = await answered(VimmaActors.scrollPosition(tab.linkedBrowser), null);
  const view = AgentDrive.viewOf(tab.linkedBrowser);
  // Only a filtered list may leave the labels as they were: an unfiltered one replaces them.
  const filtered = query !== undefined || kinds !== undefined;
  const keep = filtered ? AgentDrive.listedGen(conn, tab.linkedBrowser) : undefined;
  let listed;
  try {
    listed = await AgentAct.elements(tab, {
      query,
      kinds,
      hrefs,
      seen: (site) => (full ? undefined : listedSites.get(conn, site)),
      ...(keep !== undefined ? { keep } : {}),
    });
  } catch (e) {
    // Fixed text: an error's message could carry the page's words past the untrusted header.
    console.error("vimma agent-elements:", e);
    listed = {
      refused:
        "this page's elements could not be listed: try again in a moment, or read the page " +
        "with vimma_read_page",
    };
  }
  if ("refused" in listed) return listed;
  still();
  // docs/specs/agent-site-notes.md behaviour 4: the page's search forms, a witness for an open
  // from it.
  AgentSiteNotes.listed(tab.linkedBrowser, listed.topFields);
  const common = {
    elements: listed.elements,
    dropped: listed.dropped,
    ...(listed.repeated.length ? { repeated: listed.repeated } : {}),
    ...(listed.offscreen ? { offscreen: listed.offscreen } : {}),
    ...(listed.alike ? { alike: listed.alike } : {}),
  };
  // agent-browser-parity P14, since changed: filters that match nothing leave the agent's labels
  // as they were, so a search that found nothing does not cost the list before it. Its labels
  // are still checked at each use: their page, document and element (M25).
  if (filtered && listed.matched === 0) {
    // A collection the page never answered, or a newer one overtook, found nothing because it
    // never looked: not a search that matched nothing.
    if (!listed.answered) {
      return { refused: "the page did not answer in time: try again" };
    }
    // Said only while every frame that answered still holds them: another conversation's list
    // of the same tab takes the frames' collection.
    const kept =
      listed.kept && keep !== undefined && AgentDrive.listedGen(conn, tab.linkedBrowser) === keep;
    return { ...common, ...(kept ? { kept: true as const } : {}) };
  }
  AgentDrive.remember(conn, tab.linkedBrowser, listed.labels, "elements", scroll, view);
  if (listed.site) listedSites.set(conn, listed.site, listed.lines);
  // Only Vimma's own agent reads it (takeWidgetsListed), so an MCP connection keeps none.
  if (listed.widgets && isBuiltinConn(conn)) widgetsListed.add(conn);
  return common;
}

/**
 * An element list's options: its filters (builtin-agent B2), whether its links keep their hrefs
 * (lean-page-reading Design 12; kept unless false) and whether to give every line (agent-speed
 * S4).
 */
type ListOptions = { query?: string; kinds?: string[]; hrefs?: boolean; full?: boolean };

/**
 * Takes a slot of the connection's `agent-elements` rate for a step asked with `elements`
 * (issue #584; mcp-forms F26): counted when asked, as a list of its own, so returning the list
 * with a step is no way past the rate. Refused as `busy` before anything else of the step.
 */
function takeListSlot(conn: ConnId, tool: string, what: GateWhat) {
  if (elementCalls.take(conn, Date.now())) return;
  AgentGate.note(conn, tool, what, "busy");
  throw rateDenied(elementCalls, conn, "vimma_elements calls");
}

/** How long a match waits for its page to finish loading before it searches. */
const MATCH_LOAD_MS = 10_000;

/** A log row's detail: the labels, then the matches' words when the call named any. */
function withWords(labels: string, words: string): string {
  return labels && words ? `${labels} · ${words}` : labels || words;
}

const matchWords = (matches: readonly AgentMatch[]) =>
  matches.map((m) => `match ${m.kind} ${JSON.stringify(m.query)}`).join(" ");

/**
 * The elements a step's matches name (docs/specs/agent-act-by-match.md behaviours 3 to 12): the
 * page searched once, as a `vimma_elements` list with each match's words and kind would search
 * it, and counted against the list rate as one (behaviour 10, M32). When every match is exactly
 * one element, its labels replace the connection's on the tab, as a list's would (behaviour 11,
 * M25), and the step goes on with them as if the agent had given them: the same checks,
 * questions and log. No match is a refusal (behaviour 5). Several, or a count the search could
 * not finish, is `ambiguous` (behaviours 6 and 7): nothing is done, and only a connection that
 * may list the page (a grant, or its own list of this page) gets the candidates, whose labels
 * then replace its own. `field` names a fill's field.
 */
async function resolveMatches(
  conn: ConnId,
  tool: string,
  what: GateWhat,
  agent: AgentWorkspace,
  { win, tab }: { win: Win; tab: Tab },
  matches: readonly AgentMatch[],
  fill: boolean,
  allow: () => Promise<unknown>,
): Promise<
  | { labels: string[]; elements: string }
  | {
      url: string;
      title: string;
      ambiguous: { count: number; complete?: false; elements?: string; field?: number };
    }
> {
  // Decision 25, M129: a connection without a grant is asked, in the match's words, before the
  // page is searched, so that one the user has not allowed learns nothing of the page, not even
  // a count. A no throws the denial here; a grant leaves the step's own questions as they were.
  if (!granted(conn)) await allow();
  takeListSlot(conn, tool, what);
  const browser = tab.linkedBrowser;
  const fail = (why: string, message: string) => {
    AgentGate.note(conn, tool, what, "failed", why);
    return new AgentError("failed", message);
  };
  /** M8: the tab is still this connection's agent tab, its page the one the call was asked on. */
  const still = (url: string) => {
    if (!(sameAgentWorkspace(agent, conn) && !win.closed && isAgentTab(win, tab, agent, conn))) {
      AgentGate.note(conn, tool, what, "stopped", "changed");
      throw new AgentError(
        "failed",
        "the tab left the agent workspace while the match was searched for: list the tabs " +
          "again with vimma_tabs",
      );
    }
    if (tabUrl(tab) !== url) {
      throw fail("changed", "the page changed while the match was searched for: call it again");
    }
  };
  const asked = tabUrl(tab);
  // agent-act-by-match decision 18: a page still loading may not hold its second match yet, and
  // vimma_open returns once the page is shown, not loaded. This waits for no match to appear,
  // and a tab closed meanwhile ends it at once.
  let unlisten: () => void = () => {};
  const closed = new Promise<boolean>((resolve) => {
    const onClose = () => resolve(false);
    tab.addEventListener("TabClose", onClose, { once: true });
    unlisten = () => tab.removeEventListener("TabClose", onClose);
  });
  let loaded: boolean;
  try {
    loaded = await Promise.race([
      AgentAct.ready(browser, (wg) => !wg.isInitialDocument, Date.now() + MATCH_LOAD_MS),
      closed,
    ]);
  } finally {
    unlisten();
  }
  // The question names the page as it was asked: one that moved during the wait is refused
  // rather than shown with another page's element.
  still(asked);
  if (!loaded) {
    throw fail(
      "loading",
      "the page is still loading, so a match cannot tell that it is the only one: call " +
        "vimma_wait with query, then call this again",
    );
  }
  // Asked before the search: whether this connection may read the page's elements, which a
  // refusal's candidates are (decision 8). Labels an earlier match bound do not count: no one
  // asked the user for them, whatever became of that match's step (M129).
  const session = AgentDrive.current(conn, browser);
  const mayList = granted(conn) || (session?.source === "elements" && !session.matched);
  const scroll = await answered(VimmaActors.scrollPosition(browser), null);
  const view = AgentDrive.viewOf(browser);
  const url = tabUrl(tab);
  let listed;
  try {
    listed = await AgentAct.elements(tab, { matches, hrefs: false });
  } catch (e) {
    // Fixed text: an error's message could carry the page's words past the untrusted header.
    console.error(`vimma ${tool} match:`, e);
    listed = {
      refused:
        "this page could not be searched for the match: try again in a moment, or list it " +
        "with vimma_elements",
    };
  }
  if ("refused" in listed) throw fail("unlisted", listed.refused);
  still(url);
  if (!listed.answered) throw fail("unlisted", "the page did not answer in time: try again");
  const resolved = listed.resolved ?? [];
  const open = resolved.findIndex((r) => r.verdict !== "one");
  if (open === -1) {
    const labels = resolved.map((r) => r.label ?? "");
    if (new Set(labels).size !== labels.length) {
      throw fail(
        "ambiguous match",
        "two of the fields' matches name the same element: give one of them more words",
      );
    }
    AgentDrive.remember(conn, browser, listed.labels, "elements", scroll, view, true);
    return { labels, elements: listed.elements };
  }
  const r = resolved[open]!;
  const m = matches[open]!;
  if (r.verdict === "none") {
    let host = "";
    try {
      host = Services.io.newURI(url).host;
    } catch {
      // a page without a host is named "this tab"
    }
    throw fail("no match", agentMatchNone(m, wf(host)));
  }
  AgentGate.note(conn, tool, what, "failed", "ambiguous match");
  const give = mayList && listed.labels.size > 0;
  if (give) AgentDrive.remember(conn, browser, listed.labels, "elements", scroll, view, true);
  return {
    url: pageUrl(url),
    title: pageTitle(tab, ELEMENTS_TITLE_MAX),
    ambiguous: {
      count: r.count,
      ...(r.complete ? {} : { complete: false as const }),
      ...(give ? { elements: listed.elements } : {}),
      ...(fill ? { field: open } : {}),
    },
  };
}

/**
 * A step's element list, asked with `elements` (issue #584): the page in `tab` after the step,
 * once `ready` says it is, listed as `agent-elements` lists it, with the tab's URL and title as
 * they were at the last check that it is still the agent's (M8); or, with that URL and title,
 * why there is no list, in STEP_UNLISTED's words: `loading`, `changed` (the page's URL changed
 * while it was listed), `error` (the load ended on Firefox's error page, named in `loadError`;
 * issue #643) or `failed`. A tab that left the agent workspace or closed meanwhile is a
 * `failed` refusal that says nothing of its page, noted in `:mcp log` (M23).
 * @param what  the step's, for the log
 * @param filters  the step's `query`, `kinds` and `hrefs`
 */
async function stepList(
  conn: ConnId,
  tool: string,
  what: GateWhat,
  agent: AgentWorkspace,
  win: Win,
  tab: Tab,
  ready: () => Promise<boolean>,
  filters: ListOptions,
  settle = false,
): Promise<
  { url: string; title: string } & (
    | {
        elements: string;
        dropped: number;
        repeated?: string[];
        offscreen?: OffscreenCount;
        alike?: number;
        kept?: true;
      }
    | { unlisted: string; loadError?: string }
  )
> {
  /** The tab's page now, after checking that it is still an agent tab; or the refusal. */
  const page = () => {
    const still =
      sameAgentWorkspace(agent, conn) && !win.closed && isAgentTab(win, tab, agent, conn);
    if (!still) {
      AgentGate.note(conn, tool, what, "stopped", "changed");
      throw new AgentError(
        "failed",
        "the tab left the agent workspace before its page was listed: list the tabs again with vimma_tabs",
      );
    }
    return {
      url: pageUrl(tabUrl(tab)),
      title: pageTitle(tab, ELEMENTS_TITLE_MAX),
    };
  };
  if (!(await ready())) return { ...page(), unlisted: "loading" };
  // agent-browser-parity-2 behaviour 22: after a step that opened or changed the page, the
  // list waits for it to settle, so that a view drawn after the step's own wait is listed.
  if (settle) await AgentAct.listSettle(tab.linkedBrowser);
  const before = page();
  const loadError = AgentAct.loadError(tab.linkedBrowser);
  if (loadError) {
    AgentGate.note(conn, tool, what, "failed", "not loaded");
    return { ...before, unlisted: "error", loadError };
  }
  const url = tabUrl(tab);
  let after: { url: string; title: string } | null = null;
  let moved = false;
  const listed = await pageElements(
    conn,
    tab,
    () => {
      after = page();
      if (tabUrl(tab) !== url) {
        moved = true;
        throw new Error("moved");
      }
    },
    filters,
  ).catch((e) => {
    if (moved) return null;
    throw e;
  });
  if (!listed) return { ...(after ?? before), unlisted: "changed" };
  if ("refused" in listed) {
    AgentGate.note(conn, tool, what, "failed", "unlisted");
    return { ...page(), unlisted: "failed" };
  }
  return { ...((after ?? before) as { url: string; title: string }), ...listed };
}

/**
 * A step's read, asked with `read` (lean-page-reading Design 13; security.md M7, M8): once
 * `ready` says the page the step left `tab` on is ready, its overview, made by `agent-read`
 * itself, so that it asks its own question naming that page, or runs under the grant, exactly as
 * `vimma_read_page` would. It starts only once the step's own question was answered and its work
 * done, so it never outruns a checkpoint. Or why there is none, in STEP_UNREAD's words:
 * `loading`, `error` (Firefox's error page, named in `loadError`), `denied` (the read's question
 * was answered no or not at all; the step stands), `changed` (the page moved on while the read
 * was asked or made) or `failed`. A tab that left the agent workspace meanwhile is a `failed`
 * refusal that says nothing of its page, as for a step's list (M23). The read's question is
 * withdrawn at `until`, the step's call's end (STEP_READ_MS), and a call the agent withdrew
 * before it asks none.
 * @param what  the step's, for the log
 */
async function stepRead(
  conn: ConnId,
  state: AgentConn,
  rid: number | undefined,
  tool: string,
  what: GateWhat,
  agent: AgentWorkspace,
  win: Win,
  tab: Tab,
  ready: () => Promise<boolean>,
  until: number,
) {
  const still = () => {
    if (!(sameAgentWorkspace(agent, conn) && !win.closed && isAgentTab(win, tab, agent, conn))) {
      AgentGate.note(conn, tool, what, "stopped", "changed");
      throw new AgentError(
        "failed",
        "the tab left the agent workspace before its page was read: list the tabs again with vimma_tabs",
      );
    }
  };
  const isReady = await ready();
  still();
  if (!isReady) return { unread: "loading" };
  const loadError = AgentAct.loadError(tab.linkedBrowser);
  if (loadError) return { unread: "error", loadError };
  // A call the agent withdrew ends whole, as any call it withdraws, and asks nothing more.
  if (rid !== undefined && state.withdrawn?.has(rid)) throw denied("cancelled");
  if (Date.now() >= until) return { unread: "denied" };
  try {
    const read = await COMMANDS["agent-read"](
      conn,
      state,
      { tab: tabId(tab), overview: true },
      rid,
      until,
    );
    return { read };
  } catch (e) {
    if (e instanceof AgentError && e.reason === "cancelled") {
      // Withdrawn at `until`: unanswered in the call's time, which the step's own result keeps.
      if (Date.now() >= until && !state.withdrawn?.has(rid as number)) {
        return { unread: "denied" };
      }
      throw e;
    }
    if (e instanceof AgentError && e.code === "denied") {
      // A queue too full to ask is no answer of the user's (`busy`): the read could not be made.
      if (e.reason === "busy") return { unread: "failed" };
      return { unread: e.reason === "changed" ? "changed" : "denied" };
    }
    // The step ran whatever the read met (a page the extractor cannot answer for, say): it is
    // said as done, with fixed words for the read, never the error's, which may hold the page's.
    if (!(e instanceof AgentError)) console.error("vimma step read:", e);
    return { unread: "failed" };
  }
}

/**
 * A tab's page, ready (AgentAct.ready: loaded, or past its DOMContentLoaded and quiet a moment;
 * issue #579): a lazy tab (restored, or unloaded under memory pressure) gets its browser and
 * loads `url` in the background first (spec B2). Never selected, never shown.
 */
/** What a click or a key did, once it ran (AgentAct.activate). */
type StepRan = Exclude<Awaited<ReturnType<typeof AgentAct.activate>>, { refused: string }>;

/**
 * What a click (mcp-forms F11) and a key (agent-browser-parity P16) answer once they ran: the
 * page the tab is on, its list and overview when the call asked for them, whether a page
 * loaded, a dialog it opened, a submission Vimma stopped, why the wait stopped early and what
 * changed in place. One function for both, so that they answer the same shape.
 */
function stepAnswer(
  tab: Tab,
  list: Awaited<ReturnType<typeof stepList>> | null,
  page: Awaited<ReturnType<typeof stepRead>> | null,
  result: StepRan,
) {
  return {
    url: pageUrl(tabUrl(tab)),
    title: pageTitle(tab, ELEMENTS_TITLE_MAX),
    ...list,
    ...page,
    loading: result.loading,
    navigated: result.navigated,
    ...(result.dialog ? { dialog: result.dialog } : {}),
    ...(result.blocked ? { blocked: result.blocked } : {}),
    ...(result.stopped ? { stopped: result.stopped } : {}),
    ...(result.changed ? { changed: result.changed } : {}),
    // #2618: the labels a widget's state change turned on or focused, from the list before
    // the step; not with a new list, which may give those labels to other elements.
    ...(result.on && !list ? { on: result.on } : {}),
    ...(result.focused && !list ? { focused: result.focused } : {}),
    // agent-browser-parity P17: a double-click whose second press did not run says so.
    ...(result.once ? { once: true } : {}),
  };
}

async function loadedPage(win: Win, tab: Tab, url: string, userContextId: number) {
  const browser = tab.linkedBrowser;
  if (!tab.linkedPanel) win.gBrowser.insertBrowser(tab);
  if (tab.hasAttribute("pending") || !browser.browsingContext?.currentWindowGlobal) {
    browser.loadURI(agentUri(url), { triggeringPrincipal: agentPrincipal(userContextId) });
  }
  const ready = await AgentAct.ready(
    browser,
    (wg) => !tab.hasAttribute("pending") && !wg.isInitialDocument,
    Date.now() + LOAD_TIMEOUT_MS,
  );
  const wg = browser.browsingContext?.currentWindowGlobal;
  if (!ready || !wg)
    throw new AgentError(
      "failed",
      "the page did not load in time: wait for it with vimma_wait, then try again",
    );
  return wg;
}

/**
 * `agent-open` (agent-main-tab behaviours 1 to 3): into the tab named, else into `main`, the
 * session's main tab, else into the idle tab or a new one.
 */
async function openStep(
  conn: ConnId,
  state: AgentConn,
  { url, tab: id, elements = false, query, kinds, hrefs, read = false }: AgentArgs["agent-open"],
  rid: number | undefined,
  main: Tab | null,
) {
  // The call's end for a read after the step (lean-page-reading Design 13).
  const readBy = Date.now() + STEP_READ_MS;
  let agent = agentWorkspace(conn);
  const uri = agentUri(url);
  const mainId = main ? tabId(main) : undefined;
  const into =
    id !== undefined
      ? findAgentTab(agent, id, conn)
      : mainId
        ? findAgentTab(agent, mainId, conn)
        : null;
  const current = into ? describeTab(into.tab) : null;
  // The tab's own URL is `current`; `url` is what it would load.
  const what = {
    url: uri.spec,
    host: uri.host,
    ...(current ? { tab: current.tab, title: current.title, current: current.url } : {}),
    ...(elements ? { elements: true } : {}),
  };
  // Checked before the question too, as clicks and fills are: without a grant every open
  // asks, and an open over the rate must not be asked. Only the take after it counts. A load
  // into a tab adds none, so it has the load rate (decision 46).
  const [rate, calls] = into ? [loads, "loads"] : [opens, "new tabs"];
  if (!rate.can(conn, Date.now())) {
    throw rateDenied(rate, conn, calls);
  }
  if (elements) takeListSlot(conn, "vimma_open", what);
  // agent-one-question behaviour 7: a load would take the page from under the user.
  if (into) refuseHanded(conn, "vimma_open", what, into.tab);
  else refuseTabCap(conn, agent, what);
  const site = siteOfUrl(uri.spec);
  await askAddress(conn, "agent-open", what, state, rid, site);
  if (!rate.take(conn, Date.now())) {
    throw rateDenied(rate, conn, calls);
  }
  /**
   * The open's result, once the tab shows the page it loaded (or the load ended with none, as
   * a download does): with `elements`, once that page is ready, its list too; with `read`,
   * then its overview (lean-page-reading Design 13).
   * @param watch  the window's loads, watched from before this one started
   * @param before  the top document it replaces
   */
  /** The tab's last list before this open, its search forms a witness (site notes, behaviour 4). */
  let came: ReturnType<typeof AgentSiteNotes.before> = null;
  const openedIn = async (
    watch: ReturnType<typeof watchLoads>,
    win: Win,
    tab: Tab,
    before: number,
    from = "",
    extra: OpenExtra = {},
  ) => {
    const browser = tab.linkedBrowser;
    // agent-task-sites T6: under a grant, a redirect of this load to a site outside the task's
    // is stopped before it is sent; the agent may open that address, which asks.
    if (granted(conn)) {
      RedirectGuard.watch(browser, site, {
        taskSite: (s) => isTaskSite(conn, s),
        onStop: (host) =>
          AgentGate.note(
            conn,
            "vimma_open",
            {
              ...what,
              detail: RedirectGuard.stoppedAtHome(browser)
                ? `${uri.spec} · stopped: ${host} answered from the user's own network`
                : `${uri.spec} · stopped a redirect to ${host}`,
            },
            "stopped",
            "redirect",
          ),
      });
    }
    /** The host of a redirect the guard stopped, which ends the wait. */
    let stopped = "";
    const guard = RedirectGuard.stopped(browser).then((host) => {
      stopped = host;
      // A watch that ended without a stop leaves the wait to the load.
      return host ? false : new Promise(() => {});
    });
    const until = Date.now() + LOAD_TIMEOUT_MS;
    // A URL that differs from the page's only by its fragment stays in the same document.
    const unhashed = (u: string) => u.replace(/#.*$/s, "");
    const sameDocument = uri.spec.includes("#") && unhashed(uri.spec) === unhashed(from);
    // A tab closed during the wait ends it at once: stepList then refuses it.
    let unlisten: () => void = () => {};
    const closed = new Promise((resolve) => {
      const onClose = () => resolve(false);
      tab.addEventListener("TabClose", onClose, { once: true });
      unlisten = () => tab.removeEventListener("TabClose", onClose);
    });
    // The page this open loaded, once the tab's address has changed to it: a document current
    // before its location change still has the old address (issue #2593).
    const landed = (wg: WindowGlobalParent) =>
      !wg.isInitialDocument &&
      (wg.innerWindowId !== before || (sameDocument && tabUrl(tab) === uri.spec)) &&
      watch.located(browser, wg);
    const ready = () =>
      Promise.race([
        AgentAct.ready(browser, landed, until),
        closed as Promise<boolean>,
        guard as Promise<boolean>,
      ]);
    try {
      if (!elements && !read) {
        await Promise.race([watch.shown(browser, landed, until), closed, guard]);
      }
      const list = elements
        ? await stepList(
            conn,
            "vimma_open",
            what,
            agent,
            win,
            tab,
            ready,
            {
              query,
              kinds,
              hrefs,
            },
            true,
          )
        : null;
      const page =
        read && !stopped
          ? await stepRead(conn, state, rid, "vimma_open", what, agent, win, tab, ready, readBy)
          : null;
      if (stopped && RedirectGuard.stoppedAtHome(browser)) {
        // M117: its name has a public suffix, its address is the user's own.
        throw new AgentError(
          "failed",
          `Vimma stopped ${wf(stopped)}: it answered from an address of the user's own ` +
            "machine or network: open that address with vimma_open again to ask the user",
        );
      }
      if (stopped) {
        // agent-one-question behaviour 12: in the mode `start` only the user's own hosts are
        // guarded.
        const which =
          McpHost.askMode === "start"
            ? "one of the user's own hosts (a local address)"
            : "a site this task has not used";
        throw new AgentError(
          "failed",
          `Vimma stopped a redirect to ${wf(stopped)}, ${which}: ` +
            "open that address with vimma_open to ask the user",
        );
      }
      await noteOpen(browser, uri.spec, came);
      return { tab: tabId(tab), ...list, ...page, ...extra };
    } finally {
      unlisten();
    }
  };
  /** The open as a step in its tab (security.md M120), set as its load starts. */
  let step: object | null = null;
  /** openedIn, and the load watch ended however it ends. */
  const opened = async (
    watch: ReturnType<typeof watchLoads>,
    win: Win,
    tab: Tab,
    before: number,
    from = "",
    extra: OpenExtra = {},
  ) => {
    try {
      return await openedIn(watch, win, tab, before, from, extra);
    } finally {
      watch.end();
      AgentDownloads.stepDone(tab.linkedBrowser, step);
    }
  };
  if (current) {
    const { win, tab } = stillAsAsked(agent, current.tab, current.url, conn);
    // Again after the question: a hand-off may have come meanwhile (M112).
    refuseHanded(conn, "vimma_open", what, tab);
    const before = docOf(tab.linkedBrowser);
    came = AgentSiteNotes.before(tab.linkedBrowser);
    // A download of this load is this connection's (decision 31): its grant covers it.
    AgentDownloads.openedBy(tab.linkedBrowser, conn, uri.spec);
    step = AgentDownloads.stepped(tab.linkedBrowser, conn);
    const watch = watchLoads(win, uri);
    try {
      tab.linkedBrowser.loadURI(uri, { triggeringPrincipal: agentPrincipal(tab.userContextId) });
    } catch (e) {
      watch.end();
      throw e;
    }
    return opened(watch, win, tab, before, current.url, mainId ? { main: true } : {});
  }
  if (!sameAgentWorkspace(agent, conn)) throw denied("changed");
  // A conversation deleted while the open was asked gets no tab, and no container made for it.
  if (isBuiltinConn(conn) && !AgentGate.isConnected(conn)) throw denied("changed");
  // Again after the question: another open of the session may have come meanwhile.
  refuseTabCap(conn, agent, what);
  // agent-one-question behaviour 15: the tab already open in the agent workspace, chosen now,
  // after the question, and the session's at once, so that two opens never share it.
  const idle = idleTab();
  if (idle && !isBuiltinConn(conn) && idle.tab.linkedPanel && !idle.tab.hasAttribute("pending")) {
    const { win, tab } = idle;
    openedTab(tab, conn);
    claimMainTab(tab, conn, agentWorkspace(conn), (t) => AgentHandoff.locked(t));
    AgentTabMarks.acting(state, rid, tab, actingName(AgentGate.labelOf(conn), conn));
    const before = docOf(tab.linkedBrowser);
    AgentDownloads.openedBy(tab.linkedBrowser, conn, uri.spec);
    step = AgentDownloads.stepped(tab.linkedBrowser, conn);
    const watch = watchLoads(win, uri);
    let release: () => void;
    try {
      // In place: no focus taken and no workspace switched (M6), whether or not it is shown.
      tab.linkedBrowser.loadURI(uri, { triggeringPrincipal: agentPrincipal(tab.userContextId) });
      release = raisePriority(tab.linkedBrowser);
    } catch (e) {
      watch.end();
      throw e;
    }
    return loadingInto(
      tab,
      opened(watch, win, tab, before, tabUrl(tab), { idle: true }).finally(release),
    );
  }
  // A conversation's first tab makes its container (agent-chat-v2 Behaviour 36).
  agent = agentWorkspace(conn, { create: true });
  const principal = agentPrincipal(agent.userContextId);
  // The most recently focused normal window, in the background (decision 10): the agent's
  // container explicitly, so no routing rule moves it, and no workspace switch. An idle tab a
  // conversation, or a tab not loaded yet, cannot load in place is reopened as the new tab, in
  // its window and place (behaviour 15).
  const win =
    idle?.win ??
    lazy.BrowserWindowTracker.getTopWindow({ private: false, allowPopups: false }) ??
    normalWindows()[0];
  const ww = win && WindowWorkspaces.get(win);
  if (!win || !ww?.model)
    throw new AgentError(
      "failed",
      "there is no normal browser window to open in: ask the user to open a Vimma window, " +
        "then try again",
    );
  const watch = watchLoads(win, uri);
  let tab: Tab;
  let release: () => void;
  try {
    tab = ww.quietly(() =>
      win.gBrowser.addTab(uri.spec, {
        triggeringPrincipal: principal,
        userContextId: agent.userContextId,
        inBackground: true,
        skipAnimation: true,
        ...(idle ? { tabIndex: idle.tab.index + 1 } : {}),
      }),
    );
    openedTab(tab, conn);
    if (isBuiltinConn(conn)) {
      AgentTabOwners.give(tab, conn);
      usedTab(tab, conn);
    }
    // agent-main-tab behaviour 1: the session's first tab is its main tab.
    claimMainTab(tab, conn, agentWorkspace(conn), (t) => AgentHandoff.locked(t));
    if (idle) {
      // The idle tab's place, and its selection when the user sees it, as a given tab's is.
      if (idle.tab.selected) win.gBrowser.selectedTab = tab;
      win.gBrowser.removeTab(idle.tab, { animate: false, skipPermitUnload: true });
    }
    // agent-browser-parity behaviour 13: the call acts in the tab it opened.
    AgentTabMarks.acting(state, rid, tab, actingName(AgentGate.labelOf(conn), conn));
    AgentDownloads.openedBy(tab.linkedBrowser, conn, uri.spec);
    step = AgentDownloads.stepped(tab.linkedBrowser, conn);
    // The page it waits for loads at foreground priority, as on a tab the command names.
    release = raisePriority(tab.linkedBrowser);
  } catch (e) {
    watch.end();
    throw e;
  }
  // agent-one-question behaviour 16: how many tabs the session holds now.
  const extra: OpenExtra = idle
    ? { idle: true }
    : { count: Math.max(1, ownTabs(agentWorkspace(conn), conn).length) };
  return loadingInto(tab, opened(watch, win, tab, 0, "", extra).finally(release));
}

const COMMANDS = {
  async "agent-tabs"(
    conn: ConnId,
    state: AgentConn,
    _args: AgentArgs["agent-tabs"],
    rid: number | undefined,
  ) {
    const agent = agentWorkspace(conn);
    await ask(conn, "agent-tabs", { count: agentTabs(agent, conn).length }, state, rid);
    // The list as it is now, checked again (decision 7).
    const now = agentWorkspace(conn);
    if (now.id !== agent.id) throw denied("changed");
    return {
      tabs: agentTabs(now, conn, true).map(({ tab }) => ({
        id: tabId(tab),
        url: pageUrl(tabUrl(tab)),
        title: pageTitle(tab),
        loading: tab.hasAttribute("busy") || tab.hasAttribute("pending") || !tab.linkedPanel,
        // agent-one-question behaviour 19: the tabs it may close.
        yours: isOwnTab(tab, conn),
      })),
    };
  },

  /** @param until  a step's read: when its question is withdrawn (stepRead) */
  async "agent-read"(
    conn: ConnId,
    state: AgentConn,
    args: AgentArgs["agent-read"],
    rid: number | undefined,
    until?: number,
  ) {
    const { tab: id, format = "markdown", max_chars, overview, section, find, offset } = args;
    // A part (docs/specs/lean-page-reading.md Design 2, 10): without one the whole text, as
    // today, so that a script's read keeps its result.
    const parted =
      overview === true || section !== undefined || find !== undefined || offset !== undefined;
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const what = { ...describeTab(asked.tab), index: asked.index };
    await ask(conn, "agent-read", what, state, rid, { until });
    const { win, tab } = stillAsAsked(agent, id, what.url, conn);
    const most = Math.min(McpHost.config?.maxReadChars ?? DEFAULT_MAX_READ, MAX_READ_CHARS);
    const limit = Math.min(max_chars ?? Infinity, most);
    // A part is cut from the whole text up to the read cap, as a read without max_chars gets it:
    // a section or range past max_chars characters is still in it (Design 4, 6).
    const extracted = parted ? most : limit;
    const wg = await loadedPage(win, tab, what.url, agent.userContextId);
    let extractor;
    try {
      extractor = wg.getActor("PageExtractor");
    } catch {
      throw new AgentError(
        "failed",
        "this page cannot be read, as it is an error page or a viewer: load another page with " +
          "vimma_open, or tell the user",
      );
    }
    const options = {
      removeBoilerplate: true,
      useSimpleText: format === "text",
      sufficientLength: extracted,
      sourceUrl: what.url,
    };
    const extractBy = Date.now() + EXTRACT_TIMEOUT_MS;
    let result: unknown;
    try {
      result = await within(EXTRACT_TIMEOUT_MS, extractor.getText(options));
    } catch (e) {
      // Firefox's extractor fails on a page with an SVG link (issue #1830): its reply cannot be
      // cloned (DataCloneError), or its markdown of blocks inside the link throws (TypeError).
      // The text alone, then, read again in the page's process, within the same time.
      const name = e && typeof e === "object" && "name" in e ? e.name : null;
      if (name !== "DataCloneError" && name !== "TypeError") throw e;
      const left = Math.max(0, extractBy - Date.now());
      result = { text: await within(left, AgentActors.agentText(wg, options)) };
    }
    // The page's process's answer (PageExtractorChild), checked as any.
    const read = fieldOf(result, "text");
    if (typeof read !== "string") {
      throw new AgentError(
        "failed",
        "no text could be read from this page: call vimma_screenshot to see it, or " +
          "vimma_elements to list its controls",
      );
    }
    // The extractor resolves each link against the page's URL, user name and password included;
    // a link to the page itself it leaves on a null principal's URL, given the page's here.
    let { text, truncated } = cut(
      wf(markdownWithoutUserinfo(markdownInPageLinks(read, what.url))),
      extracted,
    );
    let part: import("../core/page-parts.mjs").ReadPartInfo | undefined;
    if (parted) {
      // The outline, forms and counts from the live page (Design 3); a page that does not
      // answer gives none, and its overview and finds stand on the text alone.
      // Asked of the document the text came from; one gone since gives none.
      const live = await AgentActors.agentOutline(wg, OUTLINE_TIMEOUT_MS);
      const got = readPart(
        text,
        { url: what.url, ...(live ?? { outline: [], forms: [], counts: {} }) },
        {
          ...(overview === true ? { overview } : {}),
          ...(section !== undefined ? { section } : {}),
          ...(find !== undefined ? { find } : {}),
          ...(offset !== undefined ? { offset } : {}),
          links: args.links === true,
          maxChars: limit,
        },
      );
      if ("error" in got) {
        // The count names the outline of the page asked about, never one it navigated to.
        stillAsAsked(agent, id, what.url, conn);
        throw new AgentError("invalid-args", got.error);
      }
      // Every part within the read cap, as the whole text is (Behaviour 7).
      const capped = cut(wf(got.text), most);
      text = capped.text;
      truncated ||= capped.truncated;
      part = got.part;
    }
    const picked = await answered(
      VimmaActors.selection(
        tab.linkedBrowser,
        overview === true ? Math.min(limit, PAGE_PARTS.opening) : limit,
      ),
      null,
    );
    let selection: string | null = picked === null ? null : wf(picked);
    let language = null;
    try {
      const meta = fieldOf(await answered(extractor.getPageMetadata(), null), "language");
      language = typeof meta === "string" && meta ? wf(meta) : null;
    } catch {
      // metadata is a nicety; the text stands without it
    }
    const title = pageTitle(tab);
    const background = !(tab.selected && Services.focus.activeWindow === win);
    // Last, once everything is collected (security.md M8): the page may have navigated or the
    // tab moved while it was read, and then nothing of it is sent.
    stillAsAsked(agent, id, what.url, conn);
    // Page JS can set the selection, so it is as untrusted as the text.
    const reply = () => ({
      url: pageUrl(what.url),
      title,
      text: wrapUntrusted(text),
      truncated,
      selection: selection === null ? null : wrapUntrusted(selection),
      language,
      background,
      ...(part ? { part } : {}),
    });
    // The whole reply line must fit the protocol's 1 MiB (decision 4): cut the longer of the
    // text and the selection until it does.
    while (jsonBytes(reply()) > MAX_LINE_LENGTH - REPLY_OVERHEAD) {
      truncated = true;
      if (selection !== null && jsonBytes(selection) >= jsonBytes(text)) {
        const n = Math.floor([...selection].length * 0.9);
        selection = n > 0 ? cut(selection, n).text : null;
      } else if (text.length) {
        text = cut(text, Math.floor([...text].length * 0.9)).text;
      } else {
        throw new AgentError(
          "failed",
          "the page's text does not fit in one reply: pass a smaller max_chars, or read a " +
            "part with section, find or offset",
        );
      }
    }
    return reply();
  },

  async "agent-open"(
    conn: ConnId,
    state: AgentConn,
    args: AgentArgs["agent-open"],
    rid: number | undefined,
  ) {
    // docs/specs/agent-main-tab.md behaviours 1 to 3: without a tab named, the session's main
    // tab, as if the agent had named it, unless it asked for a new tab. A main tab handed to the
    // user, or one another open loads into now, is passed by: a new tab opens instead. It is
    // marked before the first await, so that an open sent meanwhile passes it by too.
    const main =
      args.tab === undefined && !args.new_tab
        ? mainTabOf(agentWorkspace(conn), conn, (t) => AgentHandoff.locked(t))
        : null;
    const step = openStep(conn, state, args, rid, main);
    return main ? loadingInto(main, step) : step;
  },

  /**
   * Vimma's own page keys in an agent tab, in the background (mcp-drive D8-D17): parsed and
   * whitelisted in core before anything is asked, refused while the user is using the tab.
   */
  async "agent-keys"(
    conn: ConnId,
    state: AgentConn,
    { tab: id, keys, label }: AgentArgs["agent-keys"],
    rid: number | undefined,
  ) {
    const agent = agentWorkspace(conn);
    const parsed = keys === undefined ? { ok: true as const, steps: [] } : parseAgentKeys(keys);
    if (!parsed.ok) throw new AgentError("invalid-args", parsed.error);
    // agent-browser-parity P14: a label's element is scrolled into view first, shown in the
    // question as a step of its own.
    const steps = label === undefined ? parsed.steps : [scrollToLabelStep(label), ...parsed.steps];
    const asked = findAgentTab(agent, id, conn);
    const what = { ...describeTab(asked.tab), index: asked.index, keys: shownKeys(steps) };
    /** A denial outside the gate goes into `:mcp log` too (D14, M23). */
    const refuse = (outcome: LogOutcome & string, error: unknown = denied(outcome)) => {
      AgentGate.note(conn, "vimma_keys", what, outcome);
      return error;
    };
    // Counted when asked, before anything else is learnt, so a refused call cannot be retried
    // in a loop, nor used to watch unasked whether the user is typing in a tab (D15).
    if (!keyCalls.take(conn, Date.now())) {
      throw refuse("busy", rateDenied(keyCalls, conn, "vimma_keys calls"));
    }
    if (inUse(asked.tab.linkedBrowser)) throw refuse("in-use");
    refuseHanded(conn, "vimma_keys", what, asked.tab);
    // agent-one-question behaviour 5: a key that acts (a follow, gu, gU, H, L) on a page where it
    // pays is refused before anything is asked, and the tab is handed to the user. The first
    // such step is judged on the page as it is now; later ones when they come (`askPay`).
    const first = firstActing(steps);
    const firstPay = first ? await payStep(asked.tab.linkedBrowser, conn, first.step) : null;
    if (firstPay) {
      throw refusePayment(conn, "vimma_keys", what, asked, firstPay, { keys: what.keys });
    }
    const outcome = await ask(conn, "agent-keys", what, state, rid);
    let found;
    try {
      found = stillAsAsked(agent, id, what.url, conn);
    } catch (e) {
      throw refuse("changed", e);
    }
    const { win, tab } = found;
    // Again after the question and the awaits before it: a hand-off may have come meanwhile.
    refuseHanded(conn, "vimma_keys", what, tab);
    if (inUse(tab.linkedBrowser)) throw refuse("in-use");
    const deadline = Date.now() + KEYS_CALL_MS;
    // A lazy tab (restored, or unloaded under memory pressure) loads first, in the background.
    if (!tab.linkedPanel || tab.hasAttribute("pending")) {
      await loadedPage(win, tab, what.url, agent.userContextId);
    }
    const principal = agentPrincipal(agent.userContextId);
    /** Each load is this connection's: the load rate, its downloads (D12, decision 46). */
    const countLoad = (url: string) => {
      if (!loads.take(conn, Date.now())) return false;
      AgentDownloads.openedBy(tab.linkedBrowser, conn, url);
      // A load the keys made (a follow, gu, gU, H, L) is the call's step for its download; a
      // scroll or a find is not, so that a page cannot answer one with a file (security.md M120).
      AgentDownloads.stepDone(tab.linkedBrowser, AgentDownloads.stepped(tab.linkedBrowser, conn));
      return true;
    };
    const result = await actingStep(conn, tab.linkedBrowser, false, () =>
      AgentDrive.run(tab, steps, {
        conn,
        // D18: a follow to another site is a vimma_open of its URL, asked unless the connection's
        // grant is in force; the tab and the page it replaces are shown as for any open.
        askOpen: async (url, until) => {
          const uri = agentUri(url);
          const now = describeTab(tab);
          const open = { url: uri.spec, host: uri.host, tab: now.tab, title: now.title };
          try {
            await ask(conn, "agent-open", { ...open, current: now.url }, state, rid, { until });
            return null;
          } catch (e) {
            return (e as AgentError).reason ?? "user";
          }
        },
        // D14, M23: a follow goes into `:mcp log` with the URL it loaded, and under a grant its
        // notice names the host.
        followed: (url, keys) => {
          const uri = agentUri(url);
          AgentGate.note(
            conn,
            "vimma_keys",
            { title: what.title, keys: `${keys} → ${uri.spec}` },
            "followed",
          );
          if (outcome.grant) {
            AgentGate.announce(
              conn,
              "vimma_keys",
              { ...what, followed: uri.host },
              outcome.grant.until,
            );
          }
        },
        // agent-one-question behaviour 5: a later step that pays is refused and the tab handed
        // to the user; the steps after it do not run.
        askPay: async (step, _index, found) => {
          const pay = await payStep(tab.linkedBrowser, conn, step, found);
          if (!pay) return null;
          refusePayment(conn, "vimma_keys", what, { tab, index: what.index }, pay, {
            keys: step.keys,
          });
          return "payment";
        },
        canLoad: () => loads.can(conn, Date.now()),
        stillAgent: () =>
          sameAgentWorkspace(agent, conn) && !win.closed && isAgentTab(win, tab, agent, conn),
        // A tab handed to the user since the call began (another call's payment step) stops
        // the steps here too (M112).
        handed: () => AgentHandoff.locked(tab),
        load: (url) => {
          const uri = agentUri(url);
          if (!countLoad(uri.spec)) return false;
          tab.linkedBrowser.loadURI(uri, { triggeringPrincipal: principal });
          return true;
        },
        countLoad,
        deadline,
      }),
    );
    // A call that stopped early says so in the log, after its yes or grant (M23).
    if (result.stopped) AgentGate.note(conn, "vimma_keys", what, "stopped", result.stopped);
    return result;
  },

  /**
   * The agent workspace brought to the front with one agent tab selected (mcp-drive D2-D7):
   * asked without a grant, and applied only to the normal window that holds the tab, through the
   * ordinary workspace switch, so ctrl+^ returns. No window is raised or focused. Under the
   * connection's grant nothing is asked and the view does not change: the tab is handed to the
   * user, marked and offered on a line whose `y` makes the same switch, and nothing is locked
   * (docs/specs/agent-one-question.md behaviour 8, security.md M19).
   */
  async "agent-show"(
    conn: ConnId,
    state: AgentConn,
    { tab: id }: AgentArgs["agent-show"],
    rid: number | undefined,
  ) {
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const what = { ...describeTab(asked.tab), index: asked.index };
    // Counted when asked, before the question, so a refused show cannot loop (D7).
    if (!showCalls.take(conn, Date.now())) {
      AgentGate.note(conn, "vimma_show", what, "busy");
      throw rateDenied(showCalls, conn, "vimma_show calls");
    }
    // agent-task-sites T7: whether the page is on a site the task has not used, and asks for a
    // password or a card; the question says so, and so does the hand-off's line.
    Object.assign(what, await pageFacts(conn, asked.tab));
    // AgentQueue asks vimma_show unless the connection holds a grant, and its answer never makes
    // one (ALWAYS_ASK, HANDED_UNDER_GRANT); under the grant it runs, as a hand-off.
    const outcome = await ask(conn, "agent-show", what, state, rid);
    const handed = outcome.allow && !!outcome.grant && !outcome.answered;
    // Judged again for the line: a grant made while the page was read would have left out the
    // word about a site the task has not used.
    const facts = handed ? await pageFacts(conn, asked.tab) : {};
    let found;
    try {
      found = stillAsAsked(agent, id, what.url, conn);
    } catch (e) {
      AgentGate.note(conn, "vimma_show", what, "changed");
      throw e;
    }
    if (handed) {
      AgentHandoff.hand(
        conn,
        found.tab,
        { site: siteOfTab(found.tab) ?? "", kind: "show", url: what.url, ...facts },
        found.index,
      );
      return { handed: true };
    }
    const { win, tab } = found;
    // normalWindows() never lists a private window, so this is a normal one (D5).
    const ww = WindowWorkspaces.get(win);
    const before = ww?.model?.active;
    const refused = ww ? ww.showTab(tab) : "no workspaces in that window";
    if (refused) {
      // After a yes the log holds `yes`; this row says the show did not happen (M23).
      AgentGate.note(conn, "vimma_show", what, "failed");
      throw new AgentError("failed", refused);
    }
    const label = { client: state.agent?.client, via: state.agent?.via };
    const answered = AgentUi.askingWindow();
    const where = {
      otherWindow: !!answered && answered !== win,
      // Already on the agent workspace: only the tab changed, and ctrl+^ goes elsewhere.
      switched: before !== ww?.model?.active,
    };
    AgentGate.notify(shownNotice({ tool: "vimma_show", conn, label, what }, where));
    return { shown: true };
  },

  /**
   * One of the user's bookmarklets, named by its exact title, run in an agent tab's page
   * (docs/specs/bookmarklets.md B12-B16; security.md M63). Only at `[bookmarks] bookmarklets =
   * "agent"`, refused before anything else below it (B13). The agent sends a title, never
   * script: the URL that runs is the stored bookmark's, read again after the yes (B15). Always
   * asked, never under a grant (B14). The result says only that it ran (B16).
   */
  async "agent-bookmarklet"(
    conn: ConnId,
    state: AgentConn,
    { tab: id, name }: AgentArgs["agent-bookmarklet"],
    rid: number | undefined,
  ) {
    if (bookmarkletsSetting() !== "agent") throw new AgentError("failed", AGENTS_OFF);
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const base = { ...describeTab(asked.tab), index: asked.index };
    /** Logs a call that ended before or after the question (M23), and returns its error. */
    const refuse = (outcome: LogOutcome, error: unknown, what: GateWhat = base) => {
      AgentGate.note(conn, "vimma_bookmarklet", what, outcome);
      return error;
    };
    // Counted before the bookmark is looked up, so titles cannot be probed quickly (B16).
    if (!bookmarkletCalls.take(conn, Date.now())) {
      throw refuse("busy", rateDenied(bookmarkletCalls, conn, "vimma_bookmarklet calls"));
    }
    // One refusal for none and for several, so the agent learns no more than whether exactly
    // one bookmarklet has the title, at the rate above (B16).
    const named = await bookmarkletsNamed(name);
    const bookmark = named.length === 1 ? named[0] : undefined;
    if (!bookmark) throw refuse("failed", new AgentError("failed", NOT_ONE_BOOKMARKLET));
    if (!bookmarkletPage(asked.tab.linkedBrowser)) {
      throw refuse(
        "failed",
        new AgentError("failed", "bookmarklets run only on web pages: open one with vimma_open"),
      );
    }
    if (inUse(asked.tab.linkedBrowser)) throw refuse("in-use", denied("in-use"));
    const what = { ...base, bookmarklet: bookmark.path };
    // AgentQueue asks it every time (ALWAYS_ASK); always is said here too (B14).
    await ask(conn, "agent-bookmarklet", what, state, rid, { always: true });
    // The bookmark as stored now: a change to it while the question waited runs nothing (B15).
    const stored = await fetchBookmark(bookmark.guid);
    if (!stored || stored.url !== bookmark.url || stored.title !== bookmark.title) {
      throw refuse("changed", denied("changed"), what);
    }
    // Then the tab and its page as asked (M8), right before the run, with no await between.
    let found;
    try {
      found = stillAsAsked(agent, id, what.url, conn);
    } catch (e) {
      throw refuse("changed", e, what);
    }
    const browser = found.tab.linkedBrowser;
    // A bookmarklet acts on the page, so a handed tab refuses it too (M112).
    refuseHanded(conn, "vimma_bookmarklet", what, found.tab);
    if (inUse(browser)) throw refuse("in-use", denied("in-use"), what);
    // The level may have changed while the question waited: decided again, as the agent.
    const decided = bookmarkletDecision({
      url: stored.url,
      setting: bookmarkletsSetting(),
      by: "agent",
      where: "current",
    });
    if (decided.kind !== "run") {
      const text = decided.kind === "refuse" ? decided.text : AGENT_NOT_BOOKMARKLET;
      throw refuse("failed", new AgentError("failed", text), what);
    }
    const refused = runBookmarklet(browser, stored.url, { popups: false });
    if (refused) throw refuse("failed", new AgentError("failed", refused), what);
    return { ran: true };
  },

  /**
   * The buttons, fields, links and other clickable elements on screen in an agent tab, with
   * labels (mcp-forms F2-F7): read-only, so it runs while the user uses the tab (F27); nothing
   * on the page is touched and the tab stays in the background (M25).
   */
  async "agent-elements"(
    conn: ConnId,
    state: AgentConn,
    { tab: id, query, kinds, hrefs, full = false }: AgentArgs["agent-elements"],
    rid: number | undefined,
  ) {
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const what = { ...describeTab(asked.tab), index: asked.index };
    // Counted when asked, before the question, so a refused list cannot loop (F26).
    if (!elementCalls.take(conn, Date.now())) {
      AgentGate.note(conn, "vimma_elements", what, "busy");
      throw rateDenied(elementCalls, conn, "vimma_elements calls");
    }
    await ask(conn, "agent-elements", what, state, rid);
    /** After the yes, and once the list is made, the tab must still be as asked (M8). */
    const still = () => {
      try {
        return stillAsAsked(agent, id, what.url, conn);
      } catch (e) {
        AgentGate.note(conn, "vimma_elements", what, "changed");
        throw e;
      }
    };
    const { win, tab } = still();
    // A lazy tab (restored, or unloaded under memory pressure) loads first, in the background.
    if (!tab.linkedPanel || tab.hasAttribute("pending")) {
      await loadedPage(win, tab, what.url, agent.userContextId);
    }
    // Issue #2806: a page still loading (a vimma_open returns once its tab shows the page) is
    // listed once it is ready; one still loading at the bound is listed as it is, and said to be.
    const ready = await AgentAct.shownReady(
      tab.linkedBrowser,
      Date.now() + AGENT_WAITS.elementsReady,
    );
    // Found again after the wait: a tab moved to another window meanwhile is a new tab object,
    // and a page that moved on is refused before anything of it is listed (M8).
    const { tab: now } = still();
    // Only once the tab is as asked: a list of a page that moved on leaves no labels (M25).
    const listed = await pageElements(conn, now, still, { query, kinds, hrefs, full });
    if ("refused" in listed) {
      AgentGate.note(conn, "vimma_elements", what, "failed");
      throw new AgentError("failed", listed.refused);
    }
    // A page sets its URL and title: capped, so the reply stays within its 1 MiB line.
    return {
      url: pageUrl(what.url),
      title: pageTitle(now, ELEMENTS_TITLE_MAX),
      ...listed,
      ...(ready ? {} : { loading: true as const }),
    };
  },

  /**
   * An image of an agent tab's viewport (mcp-forms F18-F21): read-only, so it runs while the user
   * uses the tab (F27); taken in the background, the tab never selected or shown (M25), and
   * refused while a sensitive field on screen has a value. With `labels`, the labels of the
   * connection's current `vimma_elements` list of the page are drawn on it, if it has not
   * scrolled since. With `label`, only that element of the list, with a margin
   * (agent-browser-parity behaviour 9): a label that no longer names an element where the list
   * put it is refused before the question and again after it. With `save_as`, the image is a
   * PNG file in the agent download folder after a question of its own every time
   * (agent-browser-parity P19), counted as a save before anything is asked, and the agent gets
   * one line in place of the image.
   */
  async "agent-screenshot"(
    conn: ConnId,
    state: AgentConn,
    { tab: id, labels = false, full = false, label, save_as }: AgentArgs["agent-screenshot"],
    rid: number | undefined,
  ) {
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const what = { ...describeTab(asked.tab), index: asked.index };
    // Only a web page is captured (F18): refused before anything is asked or counted, and
    // AgentShot checks the page's principal again around the drawing.
    if (!/^https?:/i.test(what.url)) {
      throw new AgentError(
        "failed",
        "screenshots are taken only of http and https pages: open one with vimma_open",
      );
    }
    // Counted when asked, before the question, so a refused screenshot cannot loop (F21).
    if (!shotCalls.take(conn, Date.now())) {
      AgentGate.note(conn, "vimma_screenshot", what, "busy");
      throw rateDenied(shotCalls, conn, "vimma_screenshot calls");
    }
    // A save counts against the save rates whether then answered yes or no (agent-export
    // behaviour 12), so that a granted agent cannot raise save questions at the screenshot rate.
    if (save_as !== undefined) AgentDownloads.takeSave(conn, save_as, rateDenied);
    if (label !== undefined) {
      const refused = await labelCrop(conn, asked.tab.linkedBrowser, label);
      if (typeof refused === "string") {
        AgentGate.note(conn, "vimma_screenshot", what, "failed");
        throw new AgentError("failed", refused);
      }
    }
    await ask(conn, "agent-screenshot", what, state, rid);
    /** After the yes, and once the image is made, the tab must still be as asked (M8). */
    const still = () => {
      try {
        return stillAsAsked(agent, id, what.url, conn);
      } catch (e) {
        AgentGate.note(conn, "vimma_screenshot", what, "changed");
        throw e;
      }
    };
    const { win, tab } = still();
    // A lazy tab (restored, or unloaded under memory pressure) loads first, in the background.
    if (!tab.linkedPanel || tab.hasAttribute("pending")) {
      await loadedPage(win, tab, what.url, agent.userContextId);
    }
    const browser = tab.linkedBrowser;
    let drawn: Map<string, HintTarget> | null = null;
    let stale = false;
    // Checked again after the question: the page may have moved or hidden it meanwhile.
    const checked: { list?: ElementLabels } = {};
    const crop = label === undefined ? null : await labelCrop(conn, browser, label, checked);
    if (typeof crop === "string") {
      AgentGate.note(conn, "vimma_screenshot", what, "failed");
      throw new AgentError("failed", crop);
    }
    if (labels && crop) {
      // agent-browser-parity-2 behaviour 20: the labels of the very list whose scroll, view and
      // age the crop passed, never a list another call made meanwhile.
      drawn = checked.list?.byLabel ?? null;
      if (!drawn) throw new AgentError("failed", labelRefusal(label as string, "moved"));
    } else if (labels) {
      const list = AgentDrive.elementLabels(conn, browser);
      const now = list ? await answered(VimmaActors.scrollPosition(browser), null) : null;
      const moved = !list?.scroll || !now || now.x !== list.scroll.x || now.y !== list.scroll.y;
      if (list && !moved) drawn = list.byLabel;
      else stale = true;
    }
    let shot;
    try {
      shot = await AgentShot.capture(win, tab, drawn, full, crop, save_as !== undefined);
    } catch (e) {
      // Fixed text: an error's message could carry the page's words past the untrusted header.
      console.error("vimma agent-screenshot:", e);
      shot = {
        refused:
          "this page's screenshot could not be taken: try again in a moment, or read the " +
          "page with vimma_read_page",
      };
    }
    if ("refused" in shot) {
      AgentGate.note(conn, "vimma_screenshot", what, "failed");
      throw new AgentError("failed", shot.refused);
    }
    // Last, once the image is made (M8): a page that moved on meanwhile is not sent.
    still();
    if ("png" in shot) {
      // Read before the save's question, which may wait a minute: the page as it was drawn.
      const title = pageTitle(tab, ELEMENTS_TITLE_MAX);
      const saved = await saveScreenshot(conn, state, rid, save_as as string, {
        png: shot.png,
        width: shot.width,
        height: shot.height,
        site: new URL(what.url).host,
        ...(crop
          ? { part: `element ${label}${drawn ? " with labels" : ""}` }
          : drawn
            ? { part: "with labels" }
            : {}),
      });
      return {
        url: pageUrl(what.url),
        title,
        width: shot.width,
        height: shot.height,
        saved,
        ...(labels ? { labels: shot.drawn } : {}),
        ...(stale ? { stale: true } : {}),
        ...(crop ? { crop: true } : {}),
        ...(shot.clipped ? { clipped: true } : {}),
      };
    }
    return {
      url: pageUrl(what.url),
      title: pageTitle(tab, ELEMENTS_TITLE_MAX),
      mimeType: shot.mimeType,
      data: shot.data,
      width: shot.width,
      height: shot.height,
      ...(labels ? { labels: shot.drawn } : {}),
      ...(stale ? { stale: true } : {}),
      ...(crop ? { crop: true } : {}),
      ...(shot.clipped ? { clipped: true } : {}),
    };
  },

  /**
   * An agent tab's script errors, its page's console errors and warnings, and its failed requests
   * (mcp-forms F22-F24; security.md M30, M31): read-only, so it runs while the user uses the tab
   * (F27). Nothing runs in the page: the errors come from Firefox's own caches and the requests
   * from AgentConsole's log; the tab stays in the background (M25).
   */
  async "agent-console"(
    conn: ConnId,
    state: AgentConn,
    { tab: id, since = 0, pattern, limit, levels, requests }: AgentArgs["agent-console"],
    rid: number | undefined,
  ) {
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const what = { ...describeTab(asked.tab), index: asked.index };
    // Only a web page's (as F2): a privileged about: page, the start page or a local file moved
    // into the agent workspace is not the agent's to read. Refused before anything is asked.
    if (!/^https?:/i.test(what.url)) {
      throw new AgentError(
        "failed",
        "console output is read only of http and https pages: open one with vimma_open",
      );
    }
    // Counted when asked, before the question, so a refused read cannot loop (F26).
    if (!consoleCalls.take(conn, Date.now())) {
      AgentGate.note(conn, "vimma_console", what, "busy");
      throw rateDenied(consoleCalls, conn, "vimma_console calls");
    }
    await ask(conn, "agent-console", what, state, rid);
    /** After the yes, and once the lists are made, the tab must still be as asked (M8). */
    const still = () => {
      try {
        return stillAsAsked(agent, id, what.url, conn);
      } catch (e) {
        AgentGate.note(conn, "vimma_console", what, "changed");
        throw e;
      }
    };
    const { tab } = still();
    let read;
    try {
      read = await AgentConsole.read(tab.linkedBrowser, since, {
        pattern,
        limit,
        levels,
        requests,
      });
    } catch (e) {
      // Fixed text: an error's message could carry the page's words past the untrusted header.
      console.error("vimma agent-console:", e);
      AgentGate.note(conn, "vimma_console", what, "failed");
      throw new AgentError("failed", "this page's errors could not be read: try again in a moment");
    }
    still();
    return {
      // The page's own address and title are redacted as its entries are (agent-browser-parity
      // P9): every string of a console result is.
      url: wf(redactUrl(what.url, AGENT_PAGE_URL_MAX)),
      title: wf(redactCut(pageTitle(tab, ELEMENTS_TITLE_MAX), ELEMENTS_TITLE_MAX)),
      ...read,
    };
  },

  /**
   * A wait until `text` is on an agent tab's page, or an element on its screen matches `query`,
   * for `timeout` seconds at most (docs/specs/agent-browser-parity.md behaviour 10): asked,
   * granted and logged as a read, read-only so it runs while the user uses the tab (F27), with
   * its own rate. The page is looked at every AGENT_WAIT_FOR.everyMs in its own processes, and
   * only whether each was found comes back. The tab must stay as asked before and after each
   * look (M8): a page that moves to another address ends the wait as `changed`, so the agent
   * never learns about a page it was not allowed to read. The time running out is a result.
   */
  async "agent-wait"(
    conn: ConnId,
    state: AgentConn,
    {
      tab: id,
      text,
      query,
      text_gone: textGone,
      query_gone: queryGone,
      changes: label,
      timeout = AGENT_WAIT_FOR.defaultS,
      elements,
      hrefs,
      read,
    }: AgentArgs["agent-wait"],
    rid: number | undefined,
  ): Promise<WaitResult> {
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const what = { ...describeTab(asked.tab), index: asked.index };
    // Only a web page's (as F2): a privileged about: page, the start page or a local file moved
    // into the agent workspace is not the agent's to read. Refused before anything is asked.
    if (!/^https?:/i.test(what.url)) {
      throw new AgentError(
        "failed",
        "a wait runs only on http and https pages: open one with vimma_open",
      );
    }
    /**
     * agent-browser-parity-2 behaviour 10: the label's element in `browser` now, by the
     * connection's current list and while it is in its document (M25), or the refusal in the
     * one form; a sensitive field's label is refused outright (decision 9), since its changes
     * are the user's typing.
     */
    const watchedIn = async (browser: MozTabBrowser): Promise<HintTarget | null> => {
      if (label === undefined) return null;
      const found = AgentDrive.element(conn, browser, label);
      let refused: string | null = null;
      if ("refused" in found) refused = found.refused;
      else if (found.target.info?.sensitive) {
        refused =
          `${label} is a password, payment card or one-time-code field, which a wait does not ` +
          "watch since it changes as the user types: call vimma_wait with another element or a text";
      } else if (!(await AgentActors.agentElementAlive(found.target))) {
        refused = labelRefusal(label, "gone");
      }
      if (refused !== null || "refused" in found) {
        AgentGate.note(conn, "vimma_wait", what, "failed");
        throw new AgentError("failed", refused as string);
      }
      return found.target;
    };
    await watchedIn(asked.tab.linkedBrowser);
    // One wait at a time per connection: the rate alone would let fifteen run at once, each
    // looking at its page four times a second.
    if (waiting.has(conn)) {
      AgentGate.note(conn, "vimma_wait", what, "busy");
      throw new AgentError(
        "denied",
        "a wait is already running for this agent: wait for its result before the next",
        "busy",
      );
    }
    // Counted when asked, before the question, so a refused wait cannot loop.
    if (!waitCalls.take(conn, Date.now())) {
      AgentGate.note(conn, "vimma_wait", what, "busy");
      throw rateDenied(waitCalls, conn, "vimma_wait calls");
    }
    // A list asked with the wait takes a slot of the list's own rate when asked (decision 19).
    if (elements) takeListSlot(conn, "vimma_wait", what);
    await ask(conn, "agent-wait", what, state, rid);
    /** After the yes, and around every look, the tab must still be as asked (M8). */
    const still = () => {
      try {
        return stillAsAsked(agent, id, what.url, conn);
      } catch (e) {
        AgentGate.note(conn, "vimma_wait", what, "changed");
        throw e;
      }
    };
    const { win, tab } = still();
    // A lazy tab (restored, or unloaded under memory pressure) loads first, in the background.
    if (!tab.linkedPanel || tab.hasAttribute("pending")) {
      await loadedPage(win, tab, what.url, agent.userContextId);
    }
    const browser = tab.linkedBrowser;
    // Checked again after the question: the page may have removed it or listed anew meanwhile.
    const watched = await watchedIn(browser);
    // The document asked about: one that replaces it, even at the same address (a reload, a
    // form sent back to itself, a navigation whose address has not shown yet), ends the wait.
    const wg = browser.browsingContext?.currentWindowGlobal ?? null;
    const same = () => {
      still();
      if (!wg || browser.browsingContext?.currentWindowGlobal !== wg) {
        AgentGate.note(conn, "vimma_wait", what, "changed");
        throw denied("changed");
      }
    };
    const conditions = {
      text: text !== undefined,
      query: query !== undefined,
      textGone: textGone !== undefined,
      queryGone: queryGone !== undefined,
      changes: watched !== null,
    };
    const started = Date.now();
    const until = started + Math.min(timeout, AGENT_WAIT_FOR.maxS) * 1000;
    let ended: WaitEnd | null;
    /** The watched element's line at the wait's first look that gave one (behaviour 10). */
    let first: { line: ChangeLine; shown: boolean } | null = null;
    /** Whether a look saw the text or the match a `gone` condition waits on (decision 10). */
    const seen = { textGone: false, queryGone: false };
    waiting.add(conn);
    try {
      for (;;) {
        same();
        const { look, line } = await lookOnce(
          browser,
          wg,
          { text, query, textGone, queryGone },
          watched,
        );
        // What the look saw counts only while the tab still shows the document asked about.
        same();
        if (line && "sensitive" in line) {
          // The field became one since the list (its type changed): no wait watches it.
          AgentGate.note(conn, "vimma_wait", what, "failed");
          throw new AgentError(
            "failed",
            `${label} is now a password, payment card or one-time-code field, which a wait does ` +
              "not watch: call vimma_wait with another element or a text",
          );
        }
        if (watched && line) {
          if (first || "removed" in line)
            look.changed = first ? watchChanges(first, line) : ["removed"];
          else first = line;
        }
        ended = waitEnd(conditions, look, seen);
        // A gone condition is `absent` only if no look before the one that ended it saw it.
        seen.textGone ||= look.textGone === true;
        seen.queryGone ||= look.queryGone === true;
        // The user took the tab for a login (M93): the look stops, and the command's end says so.
        if (ended || Date.now() >= until || LoginGuard.isOn(browser)) break;
        // The connection that asked is gone: nobody waits for the answer.
        if (!AgentGate.isConnected(conn)) throw denied("cancelled");
        await new Promise((resolve) =>
          lazy.setTimeout(resolve, Math.min(AGENT_WAIT_FOR.everyMs, until - Date.now())),
        );
      }
    } finally {
      waiting.delete(conn);
    }
    const waited = Math.min(Date.now() - started, 2 * AGENT_WAIT_FOR.maxS * 1000);
    // Decision 19: once a condition held, the list and the overview as a step makes them, by
    // the list's and the read's own code; a wait that ran out of time returns neither.
    const ready = async () => notLoading(tab);
    const list =
      ended && elements
        ? await stepList(conn, "vimma_wait", what, agent, win, tab, ready, {
            ...(hrefs === undefined ? {} : { hrefs }),
          })
        : null;
    const page =
      ended && read
        ? await stepRead(
            conn,
            state,
            rid,
            "vimma_wait",
            what,
            agent,
            win,
            tab,
            ready,
            Date.now() + STEP_READ_MS,
          )
        : null;
    // The page and title of what the result carries win over the wait's own: the page may have
    // moved on (a pushState, a quick load) between the last look and the list or the read, and
    // their header must name the page they were made of, as a step's result does.
    return {
      url: pageUrl(what.url),
      title: pageTitle(tab, ELEMENTS_TITLE_MAX),
      ...(page ?? {}),
      ...(list ?? {}),
      found: ended?.found ?? null,
      waited,
      ...(ended?.absent ? { absent: true as const } : {}),
      ...(ended?.changed ? { changed: ended.changed } : {}),
    };
  },

  /**
   * Fixed facts about one element of an agent tab, by its label from the connection's last
   * `vimma_elements` there (docs/specs/agent-browser-parity.md P22; security.md M105): its tag,
   * fixed attributes, box, whether it is visible and fixed computed styles, read by Vimma's actor
   * in the element's frame; no code or selector of the agent's runs. Asked, granted and logged as
   * a read, read-only so it runs while the user uses the tab (F27), with its own rate. The label
   * is checked before the question, so one that names nothing asks nothing, and again after it;
   * the tab must still be as asked before the facts are read and once they are (M8). The page's
   * words go only inside the untrusted-content delimiters.
   */
  async "agent-inspect"(
    conn: ConnId,
    state: AgentConn,
    { tab: id, label }: AgentArgs["agent-inspect"],
    rid: number | undefined,
  ) {
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const what = { ...describeTab(asked.tab), index: asked.index, label };
    // Only a web page's (as F2): refused before anything is asked or counted.
    if (!/^https?:/i.test(what.url)) {
      throw new AgentError(
        "failed",
        "elements are inspected only on http and https pages: open one with vimma_open",
      );
    }
    // Counted when asked, before the question, so a refused inspect cannot loop.
    if (!inspectCalls.take(conn, Date.now())) {
      AgentGate.note(conn, "vimma_inspect", what, "busy");
      throw rateDenied(inspectCalls, conn, "vimma_inspect calls");
    }
    /** The label's element in `browser` now, or the refusal in the one form (behaviour 2). */
    const element = (browser: MozTabBrowser) => {
      const found = AgentDrive.element(conn, browser, label);
      if ("refused" in found) {
        AgentGate.note(conn, "vimma_inspect", what, "failed");
        throw new AgentError("failed", found.refused);
      }
      return found.target;
    };
    element(asked.tab.linkedBrowser);
    await ask(conn, "agent-inspect", what, state, rid);
    /** After the yes, and once the facts are read, the tab must still be as asked (M8). */
    const still = () => {
      try {
        return stillAsAsked(agent, id, what.url, conn);
      } catch (e) {
        AgentGate.note(conn, "vimma_inspect", what, "changed");
        throw e;
      }
    };
    const { tab } = still();
    // Checked again after the question: the page may have loaded anew or removed it meanwhile.
    const target = element(tab.linkedBrowser);
    let read;
    try {
      read = await AgentAct.inspect(tab.linkedBrowser, target, label);
    } catch (e) {
      // Fixed text: an error's message could carry the page's words past the untrusted header.
      console.error("vimma agent-inspect:", e);
      read = { refused: "Vimma could not read this element: call vimma_elements again" };
    }
    if ("refused" in read) {
      AgentGate.note(conn, "vimma_inspect", what, "failed");
      throw new AgentError("failed", read.refused);
    }
    still();
    const { facts } = read;
    return {
      url: pageUrl(what.url),
      title: pageTitle(tab, ELEMENTS_TITLE_MAX),
      element: wrapUntrusted(inspectElementText(facts)),
      box: facts.box,
      visible: facts.visible,
      // The box is in its own frame's viewport: a frame's is not the page's.
      ...(target.bc.parent ? { frame: true } : {}),
      ...(facts.secret ? { secret: facts.secret } : {}),
      ...(facts.left ? { left: facts.left } : {}),
    };
  },

  /**
   * A click on one element of an agent tab, by its label from the connection's last
   * `vimma_elements` there (mcp-forms F8-F11, F15-F17; security.md M26, M28, M29): refused
   * before the question when it is not clickable, asked every time when it submits a form or may
   * pay (mcp-checkpoints C1, C6; M33), and run in the background with the child's `click()`. A
   * tab the user is using is `in-use` (F27).
   */
  async "agent-activate"(
    conn: ConnId,
    state: AgentConn,
    {
      tab: id,
      label: given,
      match,
      elements = false,
      query,
      kinds,
      hrefs,
      read = false,
      count,
    }: AgentArgs["agent-activate"],
    rid: number | undefined,
  ) {
    // agent-browser-parity P17: the validator lets only 2 through, for a double-click.
    const double = count === 2;
    // The call's end for a read after the step (lean-page-reading Design 13).
    const readBy = Date.now() + STEP_READ_MS;
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const browser = asked.tab.linkedBrowser;
    // docs/specs/agent-act-by-match.md behaviour 9: the log row holds the match's words.
    const words = match ? matchWords([match]) : "";
    let label = given ?? "";
    let base = {
      ...describeTab(asked.tab),
      index: asked.index,
      label,
      detail: withWords(label, words),
      ...(elements ? { elements: true } : {}),
    };
    /** A refusal outside the gate goes into `:mcp log` too (M23, M32). */
    const refuse = (outcome: LogOutcome, error: unknown, what: GateWhat = base) => {
      AgentGate.note(conn, "vimma_activate", what, outcome);
      return error;
    };
    // Counted when asked, before anything else is learnt, so a refused call cannot loop (F26).
    if (!actCalls.take(conn, Date.now())) {
      throw refuse("busy", rateDenied(actCalls, conn, ACT_CALLS));
    }
    if (elements) takeListSlot(conn, "vimma_activate", base);
    if (inUse(browser)) throw refuse("in-use", denied("in-use"));
    refuseHanded(conn, "vimma_activate", base, asked.tab);
    // Behaviour 8: a match is resolved to a label first, and the step is then the labelled one.
    let matched: { labels: string[]; elements: string } | undefined;
    if (match) {
      const r = await resolveMatches(
        conn,
        "vimma_activate",
        base,
        agent,
        asked,
        [match],
        false,
        () => ask(conn, "agent-activate", base, state, rid),
      );
      if ("ambiguous" in r) throw new AgentStepAnswer(r);
      matched = r;
      label = r.labels[0]!;
      base = { ...base, label, detail: withWords(label, words) };
    }
    const found = AgentDrive.element(conn, browser, label, { acts: true });
    if ("refused" in found) throw refuse("failed", new AgentError("failed", found.refused));
    let checked;
    try {
      checked = await AgentAct.clickable(browser, found.target, label);
    } catch (e) {
      // Fixed text: an error's message could carry the page's words past the untrusted header.
      console.error("vimma agent-activate:", e);
      checked = { refused: "this element could not be checked: call vimma_elements again" };
    }
    if ("refused" in checked) {
      throw refuse("failed", new AgentError("failed", checked.refused));
    }
    // A click may load a page, which takes the load rate (F11): a yes must not end in "too many loads".
    if (!loads.can(conn, Date.now())) {
      throw refuse("busy", rateDenied(loads, conn, "loads"));
    }
    const element = checked.element;
    let submit: { method: string; action: string; host: string; fields: number } | undefined;
    if (element.submit) {
      let host = "";
      try {
        host = Services.io.newURI(element.submit.action).host;
      } catch {
        // no host to show in bold
      }
      submit = { ...element.submit, action: wf(element.submit.action), host: wf(host) };
    }
    // agent-one-question behaviour 5: a click that pays is refused, and the tab handed to the
    // user, before anything is asked.
    const pay = await AgentAct.payment(browser, { target: found.target, text: element.text });
    if (pay) throw refusePayment(conn, "vimma_activate", base, asked, pay, { label });
    // Y5: a button, or a link that leads to no other document (`javascript:`, or this page with
    // another fragment), as a page's script sends from; not an option, tab or other clickable.
    const scriptLink =
      !!element.href &&
      (/^javascript:/i.test(element.href) ||
        element.href.replace(/#.*$/s, "") === tabUrl(asked.tab).replace(/#.*$/s, ""));
    // agent-browser-parity P15: text the agent inserted in an editor of another frame of the tab
    // is sent text too, as a script of the page may send it with this click.
    // Asked only for a click that may send: a submission, or a script's button.
    let elsewhere: ReturnType<typeof AgentAct.typedElsewhere> | null = null;
    const others = () => (elsewhere ??= AgentAct.typedElsewhere(browser, found.target));
    const sent = submit
      ? withOtherFrames(await AgentAct.sent(found.target, "click"), await others())
      : null;
    // agent-one-question behaviour 6: a form that holds a secret the user entered is theirs to send.
    const secret = secretSend(sent);
    if (secret) {
      const step = { target: found.target, text: element.text ?? "", kind: secret };
      throw refuseSecret(conn, "vimma_activate", base, asked, step, label);
    }
    // mcp-consequence K1-K5: under a grant a form that pays nothing and sends no text, personal
    // details, secret or file runs unasked; `a` on the question of one that may be allowed makes
    // its button on this site run so for the rest of the grant.
    let covered: true | string | undefined;
    let here: { site: string; key: string } | null = null;
    if (submit && element.submit && !pay) {
      const step = { pay: false, sent };
      const site = siteOfTab(asked.tab);
      const key = mayAllowHere(step)
        ? allowanceKey({
            site,
            method: element.submit.method,
            action: element.submit.action,
            text: element.text ?? "",
          })
        : null;
      if (key) here = { site: wf(site), key };
      covered = isConsequential(step) ? (key ?? undefined) : true;
    }
    // docs/specs/agent-typed-sends.md Y1-Y3: a click that sends no form and follows no link, in a
    // document where the agent typed text or personal details, may be a script sending them: it
    // asks as such a form does, and `a` allows that button on this site for the rest of the grant.
    let typed:
      (import("../core/agent-checkpoint.mjs").SentFields & { text: string; site: string }) | null =
      null;
    /** The generation of the typed fields the question shows, which the click names (Y4). */
    let typedGen = undefined as number | undefined;
    /**
     * Asks in any mode (M117): a script's step beside a secret the user entered (M116), or one
     * whose fields a frame did not report in time, which a page could stall on purpose.
     */
    let typedAsks = false;
    const sends = element.kind === "button" ? !element.href : scriptLink;
    if (!element.submit && !pay && sends) {
      const own = await AgentAct.typed(found.target);
      typedGen = own?.gen;
      const left = withOtherFrames(own, await others());
      typedAsks = !left || left.unread === true || !!secretSend(left);
      const step = { pay: false, sent: left };
      if (!left || ((left.fields.length > 0 || left.more > 0) && isConsequential(step))) {
        const site = siteOfTab(asked.tab);
        const key = mayAllowHere(step)
          ? allowanceKey({
              site,
              method: "script",
              action: tabUrl(asked.tab),
              text: element.text ?? "",
            })
          : null;
        if (key) here = { site: wf(site), key };
        covered = key ?? undefined;
        typed = {
          ...(left
            ? { fields: left.fields, hidden: left.hidden, more: left.more }
            : { fields: [], hidden: 0, more: 0, unread: true as true }),
          text: wf(element.text ?? ""),
          site: wf(site),
        };
      }
    }
    // P17, security.md M110: a double-click whose second click would pay, send a form or what
    // was typed, or load a page again is refused before the question, so that one yes never
    // stands for two of them. A link stays on its page only when it names a fragment of its own
    // document: one without a fragment loads that document again.
    if (double) {
      const href = element.href ?? "";
      const own = found.target.wg?.documentURI?.spec ?? tabUrl(asked.tab);
      const leaves =
        !!href &&
        !/^javascript:/i.test(href) &&
        !(href.includes("#") && href.replace(/#.*$/s, "") === own.replace(/#.*$/s, ""));
      const no = doubleRefusal(label, {
        submit: !!element.submit,
        pay: !!pay || (await AgentAct.mayPay(browser, found.target, element.text ?? "")),
        leaves,
        typed: !!typed,
      });
      if (no) throw refuse("failed", new AgentError("failed", no));
    }
    // agent-one-question behaviour 3: in the mode `start` the grant covers this send.
    const underGrant =
      (!!submit || !!typed) &&
      !typedAsks &&
      sendRunsUnderGrant(conn, element.submit?.action ?? null);
    if (underGrant) covered = true;
    const grantedNow = granted(conn);
    const what = {
      ...base,
      kind: element.kind,
      text: wf(element.text ?? ""),
      detail: withWords(wf(actDetail(label, element, double ? 2 : 1)), words),
      ...(double ? { count: 2 } : {}),
      ...(submit ? { submit } : {}),
      // The marks of K2 decided whether it asks; the question and the log show what it sends.
      ...(sent ? { sent: unmarked(sent) } : {}),
      ...(pay ? { pay } : {}),
      ...(pay ? await pageFacts(conn, asked.tab) : {}),
      ...(typed ? { typed } : {}),
      ...(here && grantedNow ? { here } : {}),
    };
    // F15, mcp-checkpoints C1: a submission or a payment asks every time, also under a grant,
    // and its yes neither makes nor ends a grant, but for a form the grant covers (above).
    await ask(conn, "agent-activate", what, state, rid, {
      always: !!submit || !!pay || !!typed,
      covered,
    });
    let found2;
    try {
      found2 = stillAsAsked(agent, id, what.url, conn);
    } catch (e) {
      throw refuse("changed", e, what);
    }
    const { win, tab } = found2;
    // Again after the question and the awaits before it: a hand-off may have come meanwhile.
    refuseHanded(conn, "vimma_activate", what, tab);
    if (inUse(tab.linkedBrowser)) throw refuse("in-use", denied("in-use"), what);
    const result = await actingStep(conn, tab.linkedBrowser, true, () =>
      AgentAct.activate(tab.linkedBrowser, found.target, {
        label,
        // agent-typed-sends Y4: the child clicks only while no fill came after the question.
        ...(typedGen !== undefined ? { typed: typedGen } : {}),
        // The child clicks only if the element still submits there, and lets only that through.
        submit: element.submit
          ? {
              method: element.submit.method,
              action: element.submit.action,
              // mcp-consequence K1, K5: what the child checks again just before the press; a
              // send the grant covers in the mode `start` is checked there for a secret only.
              ...(covered === true && !underGrant ? { check: "harmless" } : {}),
              ...(typeof covered === "string" ? { check: "allowed" } : {}),
            }
          : null,
        href: element.href ?? null,
        // #2618: what a state change turned on is named by this list's labels.
        labels: AgentDrive.current(conn, tab.linkedBrowser)?.byLabel ?? null,
        inUse: () => inUse(tab.linkedBrowser),
        // agent-one-question behaviour 3 (M117): a form the page's script submits as this step's
        // result runs as the step does, when the grant ran the step unasked in the mode `start`.
        open: McpHost.askMode === "start" && granted(conn) && (underGrant || !(submit || typed)),
        double,
      }),
    );
    if ("refused" in result) {
      if (result.blocked) {
        const stopped = { ...what, detail: `${what.detail} · stopped a form to ${result.blocked}` };
        AgentGate.note(conn, "vimma_activate", stopped, "stopped", "unasked submission");
      }
      throw refuse("failed", new AgentError("failed", result.refused), what);
    }
    if (result.navigated) {
      // The page the labels named is gone, and the load was this connection's.
      AgentDrive.drop(conn, tab.linkedBrowser);
      loads.take(conn, Date.now());
    }
    const now = WorkspaceStore.agent;
    if (!now || now.id !== agent.id || win.closed || !isAgentTab(win, tab, agent, conn)) {
      // The tab left the agent workspace while the click's page loaded: nothing of it is said.
      AgentGate.note(conn, "vimma_activate", what, "stopped", "changed");
      throw new AgentError(
        "failed",
        "the tab left the agent workspace after the click: list the tabs again with vimma_tabs",
      );
    }
    if (result.blocked) {
      // M23, M28: a submission Vimma stopped is a row of its own, naming where it would have gone.
      const stopped = { ...what, detail: `${what.detail} · stopped a form to ${result.blocked}` };
      AgentGate.note(conn, "vimma_activate", stopped, "stopped", "unasked submission");
    }
    if (result.stopped) AgentGate.note(conn, "vimma_activate", what, "stopped", result.stopped);
    // The page the click left, once it is ready: a page still loading is not listed (#584).
    const list = elements
      ? await stepList(
          conn,
          "vimma_activate",
          what,
          agent,
          win,
          tab,
          async () => notLoading(tab),
          {
            query,
            kinds,
            hrefs,
          },
          true,
        )
      : null;
    // Then its overview (lean-page-reading Design 13), asked as a read of that page.
    const page = read
      ? await stepRead(
          conn,
          state,
          rid,
          "vimma_activate",
          what,
          agent,
          win,
          tab,
          async () => notLoading(tab),
          readBy,
        )
      : null;
    const answer = stepAnswer(tab, list, page, result);
    // docs/specs/agent-act-by-match.md behaviour 9: what a match acted on. Added to the answer
    // rather than to its literal, which keeps the step's inferred result type as it was.
    if (matched) Object.assign(answer, { matched });
    return answer;
  },

  /**
   * One key of a fixed set to one element of an agent tab, by its label from the connection's
   * last `vimma_elements` there (docs/specs/agent-browser-parity.md P16; security.md M108):
   * refused before the question for a secret, file, hidden or disabled element; asked, granted,
   * rate-limited with clicks and logged as a click is; asked every time as a form's submission
   * when Enter in a field submits its form, as a payment on a page that may pay, and, for Enter
   * and Space, as a script's send when the agent typed in the document (mcp-checkpoints C1, C6;
   * agent-typed-sends Y1-Y3). Run in the background through `Vimma:AgentElement`, so the page
   * sees untrusted key events and types nothing. A tab the user is using is `in-use` (F27).
   */
  async "agent-press"(
    conn: ConnId,
    state: AgentConn,
    {
      tab: id,
      label: given,
      match,
      key,
      elements = false,
      query,
      kinds,
      hrefs,
      read = false,
    }: AgentArgs["agent-press"],
    rid: number | undefined,
  ) {
    const tool = "vimma_press";
    // The call's end for a read after the step (lean-page-reading Design 13).
    const readBy = Date.now() + STEP_READ_MS;
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const browser = asked.tab.linkedBrowser;
    // docs/specs/agent-act-by-match.md behaviour 9: the log row holds the match's words.
    const words = match ? matchWords([match]) : "";
    let label = given ?? "";
    let base = {
      ...describeTab(asked.tab),
      index: asked.index,
      label,
      key,
      detail: withWords(label ? `${key} on ${label}` : key, words),
      ...(elements ? { elements: true } : {}),
    };
    /** A refusal outside the gate goes into `:mcp log` too (M23, M32). */
    const refuse = (outcome: LogOutcome, error: unknown, what: GateWhat = base) => {
      AgentGate.note(conn, tool, what, outcome);
      return error;
    };
    // Counted with clicks when asked, before anything else is learnt, so a refused call cannot
    // loop (F26).
    if (!actCalls.take(conn, Date.now())) {
      throw refuse("busy", rateDenied(actCalls, conn, ACT_CALLS));
    }
    if (elements) takeListSlot(conn, tool, base);
    if (inUse(browser)) throw refuse("in-use", denied("in-use"));
    refuseHanded(conn, tool, base, asked.tab);
    // Behaviour 8: a match is resolved to a label first, and the step is then the labelled one.
    let matched: { labels: string[]; elements: string } | undefined;
    if (match) {
      const r = await resolveMatches(conn, tool, base, agent, asked, [match], false, () =>
        ask(conn, "agent-press", base, state, rid),
      );
      if ("ambiguous" in r) throw new AgentStepAnswer(r);
      matched = r;
      label = r.labels[0]!;
      base = { ...base, label, detail: withWords(`${key} on ${label}`, words) };
    }
    const found = AgentDrive.element(conn, browser, label, { acts: true });
    if ("refused" in found) throw refuse("failed", new AgentError("failed", found.refused));
    let checked;
    try {
      checked = await AgentAct.pressable(browser, found.target, label, key);
    } catch (e) {
      // Fixed text: an error's message could carry the page's words past the untrusted header.
      console.error("vimma agent-press:", e);
      checked = { refused: "Vimma could not check this element: call vimma_elements again" };
    }
    if ("refused" in checked) {
      throw refuse("failed", new AgentError("failed", checked.refused));
    }
    // A key may load a page, which takes the load rate (F11).
    if (!loads.can(conn, Date.now())) {
      throw refuse("busy", rateDenied(loads, conn, "loads"));
    }
    const element = checked.element;
    let submit: { method: string; action: string; host: string; fields: number } | undefined;
    if (element.submit) {
      let host = "";
      try {
        host = Services.io.newURI(element.submit.action).host;
      } catch {
        // no host to show in bold
      }
      submit = { ...element.submit, action: wf(element.submit.action), host: wf(host) };
    }
    // agent-one-question behaviour 5: any key on a page that pays is refused, since the page's
    // script decides what a key does there; mcp-checkpoints Behaviour 4: what Enter's submission
    // sends.
    const by = submit ? "form" : "click";
    const pay = await AgentAct.payment(browser, { target: found.target, by, text: element.text });
    if (pay) throw refusePayment(conn, tool, base, asked, pay, { label });
    let elsewhere: ReturnType<typeof AgentAct.typedElsewhere> | null = null;
    const others = () => (elsewhere ??= AgentAct.typedElsewhere(browser, found.target));
    const sent = submit
      ? withOtherFrames(await AgentAct.sent(found.target, "form"), await others())
      : null;
    // agent-one-question behaviour 6: Enter never sends a secret the user entered either.
    const secret = secretSend(sent);
    if (secret) {
      const step = { target: found.target, text: element.text ?? "", kind: secret };
      throw refuseSecret(conn, tool, base, asked, step, label);
    }
    /** What an allowance of `a` names: the key and the element, never a click on it. */
    const allowText = `${key} ${element.text ?? ""}`;
    // mcp-consequence K1-K5, as for a click on the form's button.
    let covered: true | string | undefined;
    let here: { site: string; key: string } | null = null;
    if (submit && element.submit && !pay) {
      const step = { pay: false, sent };
      const site = siteOfTab(asked.tab);
      const allowKey = mayAllowHere(step)
        ? allowanceKey({
            site,
            method: element.submit.method,
            action: element.submit.action,
            text: allowText,
          })
        : null;
      if (allowKey) here = { site: wf(site), key: allowKey };
      covered = isConsequential(step) ? (allowKey ?? undefined) : true;
    }
    // agent-typed-sends Y1-Y3: Enter and Space are the keys a page's script sends from, as from
    // a button; after the agent typed in the document they ask as such a send does.
    let typed:
      (import("../core/agent-checkpoint.mjs").SentFields & { text: string; site: string }) | null =
      null;
    let typedGen = undefined as number | undefined;
    /**
     * Asks in any mode (M117): a script's step beside a secret the user entered (M116), or one
     * whose fields a frame did not report in time, which a page could stall on purpose.
     */
    let typedAsks = false;
    if (!submit && !pay && (key === "Enter" || key === "Space")) {
      const own = await AgentAct.typed(found.target);
      typedGen = own?.gen;
      const left = withOtherFrames(own, await others());
      typedAsks = !left || left.unread === true || !!secretSend(left);
      const step = { pay: false, sent: left };
      if (!left || ((left.fields.length > 0 || left.more > 0) && isConsequential(step))) {
        const site = siteOfTab(asked.tab);
        const allowKey = mayAllowHere(step)
          ? allowanceKey({ site, method: "script", action: tabUrl(asked.tab), text: allowText })
          : null;
        if (allowKey) here = { site: wf(site), key: allowKey };
        covered = allowKey ?? undefined;
        typed = {
          ...(left
            ? { fields: left.fields, hidden: left.hidden, more: left.more }
            : { fields: [], hidden: 0, more: 0, unread: true as true }),
          text: wf(element.text ?? ""),
          site: wf(site),
        };
      }
    }
    // agent-one-question behaviour 3: in the mode `start` the grant covers this send.
    const underGrant =
      (!!submit || !!typed) &&
      !typedAsks &&
      sendRunsUnderGrant(conn, element.submit?.action ?? null);
    if (underGrant) covered = true;
    const grantedNow = granted(conn);
    const what = {
      ...base,
      kind: element.kind,
      text: wf(element.text ?? ""),
      detail: withWords(wf(pressDetail(label, key, element)), words),
      ...(submit ? { submit } : {}),
      ...(sent ? { sent: unmarked(sent) } : {}),
      ...(pay ? { pay } : {}),
      ...(pay ? await pageFacts(conn, asked.tab) : {}),
      ...(typed ? { typed } : {}),
      ...(here && grantedNow ? { here } : {}),
    };
    // F15, mcp-checkpoints C1: a submission, a payment or a send of typed text asks every time,
    // also under a grant, but for a form the grant covers (above).
    await ask(conn, "agent-press", what, state, rid, {
      always: !!submit || !!pay || !!typed,
      covered,
    });
    let found2;
    try {
      found2 = stillAsAsked(agent, id, what.url, conn);
    } catch (e) {
      throw refuse("changed", e, what);
    }
    const { win, tab } = found2;
    // Again after the question and the awaits before it: a hand-off may have come meanwhile.
    refuseHanded(conn, tool, what, tab);
    if (inUse(tab.linkedBrowser)) throw refuse("in-use", denied("in-use"), what);
    const result = await actingStep(conn, tab.linkedBrowser, true, () =>
      AgentAct.activate(tab.linkedBrowser, found.target, {
        label,
        press: key,
        ...(typedGen !== undefined ? { typed: typedGen } : {}),
        // The child submits only to the method and destination asked, and lets only that through.
        submit: element.submit
          ? {
              method: element.submit.method,
              action: element.submit.action,
              ...(covered === true && !underGrant ? { check: "harmless" } : {}),
              ...(typeof covered === "string" ? { check: "allowed" } : {}),
            }
          : null,
        href: null,
        // #2618: what a state change turned on is named by this list's labels.
        labels: AgentDrive.current(conn, tab.linkedBrowser)?.byLabel ?? null,
        inUse: () => inUse(tab.linkedBrowser),
        // agent-one-question behaviour 3 (M117): a form the page's script submits as this step's
        // result runs as the step does, when the grant ran the step unasked in the mode `start`.
        open: McpHost.askMode === "start" && granted(conn) && (underGrant || !(submit || typed)),
      }),
    );
    if ("refused" in result) {
      if (result.blocked) {
        const stopped = { ...what, detail: `${what.detail} · stopped a form to ${result.blocked}` };
        AgentGate.note(conn, tool, stopped, "stopped", "unasked submission");
      }
      throw refuse("failed", new AgentError("failed", result.refused), what);
    }
    if (result.navigated) {
      // The page the labels named is gone, and the load was this connection's.
      AgentDrive.drop(conn, tab.linkedBrowser);
      loads.take(conn, Date.now());
    }
    const now = WorkspaceStore.agent;
    if (!now || now.id !== agent.id || win.closed || !isAgentTab(win, tab, agent, conn)) {
      AgentGate.note(conn, tool, what, "stopped", "changed");
      throw new AgentError(
        "failed",
        "the tab left the agent workspace after the key: list the tabs again with vimma_tabs",
      );
    }
    if (result.blocked) {
      const stopped = { ...what, detail: `${what.detail} · stopped a form to ${result.blocked}` };
      AgentGate.note(conn, tool, stopped, "stopped", "unasked submission");
    }
    if (result.stopped) AgentGate.note(conn, tool, what, "stopped", result.stopped);
    const list = elements
      ? await stepList(
          conn,
          tool,
          what,
          agent,
          win,
          tab,
          async () => notLoading(tab),
          {
            query,
            kinds,
            hrefs,
          },
          true,
        )
      : null;
    const page = read
      ? await stepRead(
          conn,
          state,
          rid,
          tool,
          what,
          agent,
          win,
          tab,
          async () => notLoading(tab),
          readBy,
        )
      : null;
    const answer = stepAnswer(tab, list, page, result);
    // Behaviour 9, as for a click.
    if (matched) Object.assign(answer, { matched });
    return answer;
  },

  /**
   * Hovers one element of an agent tab, by its label from the connection's last
   * `vimma_elements` there, as a mouse resting on it would (docs/specs/hover.md decision 9;
   * security.md M67); or, with `release`, ends the connection's hover in the tab. A hover is
   * asked, granted, rate-limited with clicks and logged as a click is, refused only for a
   * label that names nothing on an http or https page, and denied while the user uses the tab
   * (F27). It runs in the background through `Vimma:AgentElement`, so the page sees untrusted
   * events, and holds until released. A release is neither asked nor counted: it ends only the
   * hover this connection began, which was asked, and runs page code only when there is one.
   */
  async "agent-hover"(
    conn: ConnId,
    state: AgentConn,
    args: AgentArgs["agent-hover"],
    rid: number | undefined,
  ) {
    const { tab: id } = args;
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const browser = asked.tab.linkedBrowser;
    if (args.release === true) {
      const released = HoverOps.agentRelease(browser, conn);
      return {
        url: pageUrl(tabUrl(asked.tab)),
        title: pageTitle(asked.tab, ELEMENTS_TITLE_MAX),
        released,
      };
    }
    const { label: given, match, elements = false, query, kinds, hrefs } = args;
    // A release or the connection's end that overtakes this call ends it (M67).
    const call = HoverOps.agentCall(browser, conn);
    /** The user's own hover in the tab is theirs: an agent's would replace it. */
    const usersTab = (b: MozBrowser) => inUse(b) || HoverOps.userHovering(b);
    // docs/specs/agent-act-by-match.md behaviour 9: the log row holds the match's words.
    const words = match ? matchWords([match]) : "";
    let label = given ?? "";
    let base = {
      ...describeTab(asked.tab),
      index: asked.index,
      label,
      detail: withWords(label, words),
      ...(elements ? { elements: true } : {}),
    };
    /** A refusal outside the gate goes into `:mcp log` too (M23, M32). */
    const refuse = (outcome: LogOutcome, error: unknown, what: GateWhat = base) => {
      AgentGate.note(conn, "vimma_hover", what, outcome);
      return error;
    };
    // Counted when asked, before anything else is learnt, so a refused call cannot loop (F26).
    if (!actCalls.take(conn, Date.now())) {
      throw refuse("busy", rateDenied(actCalls, conn, ACT_CALLS));
    }
    if (elements) takeListSlot(conn, "vimma_hover", base);
    if (usersTab(browser)) throw refuse("in-use", denied("in-use"));
    // A hover moves the page under the user, so a handed tab refuses it before the search too.
    if (match) refuseHanded(conn, "vimma_hover", base, asked.tab);
    // Behaviour 8: a match is resolved to a label first, and the step is then the labelled one.
    let matched: { labels: string[]; elements: string } | undefined;
    if (match) {
      const r = await resolveMatches(conn, "vimma_hover", base, agent, asked, [match], false, () =>
        ask(conn, "agent-hover", base, state, rid),
      );
      if ("ambiguous" in r) throw new AgentStepAnswer(r);
      matched = r;
      label = r.labels[0]!;
      base = { ...base, label, detail: withWords(label, words) };
    }
    const found = AgentDrive.element(conn, browser, label, { acts: true });
    if ("refused" in found) throw refuse("failed", new AgentError("failed", found.refused));
    let checked;
    try {
      checked = await AgentAct.hoverable(browser, found.target, label);
    } catch (e) {
      // Fixed text: an error's message could carry the page's words past the untrusted header.
      console.error("vimma agent-hover:", e);
      checked = { refused: "this element could not be checked: call vimma_elements again" };
    }
    if ("refused" in checked) throw refuse("failed", new AgentError("failed", checked.refused));
    // A hover's handlers may load a page, which takes the load rate (F11).
    if (!loads.can(conn, Date.now())) throw refuse("busy", rateDenied(loads, conn, "loads"));
    const { element } = checked;
    const what = {
      ...base,
      kind: wf(element.kind),
      text: wf(element.text),
      detail: withWords(wf(`${label} ${element.kind} "${element.text}"`), words),
    };
    await ask(conn, "agent-hover", what, state, rid);
    let found2;
    try {
      found2 = stillAsAsked(agent, id, what.url, conn);
    } catch (e) {
      throw refuse("changed", e, what);
    }
    const { win, tab } = found2;
    // A hover moves the page under the user, so a handed tab refuses it too (M112).
    refuseHanded(conn, "vimma_hover", what, tab);
    if (usersTab(tab.linkedBrowser)) throw refuse("in-use", denied("in-use"), what);
    if (!call.stillWanted()) {
      throw refuse(
        "stopped",
        new AgentError("failed", "the hover was released before it ran: call vimma_hover again"),
        what,
      );
    }
    const run = HoverOps.agentBegin(tab.linkedBrowser, found.target, conn);
    const result = await AgentShot.acting(tab.linkedBrowser, () =>
      AgentAct.activate(tab.linkedBrowser, found.target, {
        label,
        submit: null,
        href: null,
        // #2618: what a state change turned on is named by this list's labels.
        labels: AgentDrive.current(conn, tab.linkedBrowser)?.byLabel ?? null,
        inUse: () => usersTab(tab.linkedBrowser),
        hover: true,
        still: call.stillWanted,
      }),
    );
    const hovered = HoverOps.agentRan(
      tab.linkedBrowser,
      run,
      found.target,
      conn,
      !("refused" in result) && !result.navigated,
      element.text,
    );
    if ("refused" in result) {
      if (result.blocked) {
        const stopped = { ...what, detail: `${what.detail} · stopped a form to ${result.blocked}` };
        AgentGate.note(conn, "vimma_hover", stopped, "stopped", "unasked submission");
      }
      throw refuse("failed", new AgentError("failed", result.refused), what);
    }
    if (result.navigated) {
      // The page the labels named is gone, and the load was this connection's.
      AgentDrive.drop(conn, tab.linkedBrowser);
      loads.take(conn, Date.now());
    }
    const now = WorkspaceStore.agent;
    if (!now || now.id !== agent.id || win.closed || !isAgentTab(win, tab, agent, conn)) {
      HoverOps.agentRelease(tab.linkedBrowser, conn);
      AgentGate.note(conn, "vimma_hover", what, "stopped", "changed");
      throw new AgentError(
        "failed",
        "the tab left the agent workspace after the hover: list the tabs again with vimma_tabs",
      );
    }
    if (result.blocked) {
      const stopped = { ...what, detail: `${what.detail} · stopped a form to ${result.blocked}` };
      AgentGate.note(conn, "vimma_hover", stopped, "stopped", "unasked submission");
    }
    if (result.stopped) AgentGate.note(conn, "vimma_hover", what, "stopped", result.stopped);
    const list = elements
      ? await stepList(conn, "vimma_hover", what, agent, win, tab, async () => notLoading(tab), {
          query,
          kinds,
          hrefs,
        })
      : null;
    return {
      url: pageUrl(tabUrl(tab)),
      title: pageTitle(tab, ELEMENTS_TITLE_MAX),
      ...list,
      loading: result.loading,
      navigated: result.navigated,
      hovered: hovered && HoverOps.status(tab.linkedBrowser) !== null,
      ...(result.dialog ? { dialog: result.dialog } : {}),
      ...(result.blocked ? { blocked: result.blocked } : {}),
      ...(result.stopped ? { stopped: result.stopped } : {}),
      ...(result.changed ? { changed: result.changed } : {}),
      // #2618: the labels a widget's state change turned on or focused, from the list before
      // the step; not with a new list, which may give those labels to other elements.
      ...(result.on && !list ? { on: result.on } : {}),
      ...(result.focused && !list ? { focused: result.focused } : {}),
      // Behaviour 9, as for a click.
      ...(matched ? { matched } : {}),
    };
  },

  /**
   * Fills fields of an agent tab, by their labels from the connection's last `vimma_elements`
   * there (mcp-forms F12-F14; security.md M27): every field is checked before the question and
   * any refused one refuses the call; a fill that submits asks every time (F15, M28); the fields
   * are set in the background, in order, each checked again in its child just before. A tab the
   * user is using is `in-use` (F27). Fills share the clicks' rate (F26).
   */
  async "agent-fill"(
    conn: ConnId,
    state: AgentConn,
    {
      tab: id,
      fields,
      submit: submitArg,
      elements = false,
      query,
      kinds,
      hrefs,
      read = false,
    }: AgentArgs["agent-fill"],
    rid: number | undefined,
  ) {
    // The call's end for a read after the step (lean-page-reading Design 13).
    const readBy = Date.now() + STEP_READ_MS;
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const browser = asked.tab.linkedBrowser;
    const matches = fields.flatMap((f) => (f.match ? [f.match] : []));
    // docs/specs/agent-act-by-match.md behaviour 9: the log row holds the matches' words.
    const words = matches.length ? matchWords(matches) : "";
    const labels = fields.flatMap((f) => (f.label ? [f.label] : [])).join(" ");
    let base = {
      ...describeTab(asked.tab),
      index: asked.index,
      detail: withWords(labels, words),
      ...(elements ? { elements: true } : {}),
    };
    /** A refusal outside the gate goes into `:mcp log` too (M23, M32). */
    const refuse = (outcome: LogOutcome, error: unknown, what: GateWhat = base, why?: string) => {
      AgentGate.note(conn, "vimma_fill", what, outcome, why);
      return error;
    };
    // Counted when asked, before anything else is learnt, so a refused call cannot loop (F26).
    if (!actCalls.take(conn, Date.now())) {
      throw refuse("busy", rateDenied(actCalls, conn, ACT_CALLS));
    }
    if (elements) takeListSlot(conn, "vimma_fill", base);
    if (inUse(browser)) throw refuse("in-use", denied("in-use"));
    refuseHanded(conn, "vimma_fill", base, asked.tab);
    // Behaviour 12: every match is resolved before any field is set, and one that is not
    // exactly one element sets none.
    let matched: { labels: string[]; elements: string } | undefined;
    let resolvedLabels: string[] = [];
    if (matches.length) {
      const r = await resolveMatches(conn, "vimma_fill", base, agent, asked, matches, true, () =>
        ask(conn, "agent-fill", base, state, rid),
      );
      if ("ambiguous" in r) {
        // The field the refusal names, counted among all fields, not only the matched ones.
        const at = r.ambiguous.field ?? 0;
        const field = fields.findIndex((f) => f.match === matches[at]);
        throw new AgentStepAnswer({ ...r, ambiguous: { ...r.ambiguous, field } });
      }
      matched = r;
      resolvedLabels = r.labels;
      base = { ...base, detail: withWords(resolvedLabels.join(" "), words) };
    }
    let nextMatched = 0;
    const named = fields.map((f) => ({
      label: f.label ?? resolvedLabels[nextMatched++]!,
      value: f.value,
    }));
    const steps: {
      label: string;
      target: HintTarget;
      value: string | boolean;
      name: string;
      field: import("../core/agent-act.mjs").FillTarget;
    }[] = [];
    for (const { label, value } of named) {
      const found = AgentDrive.element(conn, browser, label, { acts: true });
      if ("refused" in found) throw refuse("failed", new AgentError("failed", found.refused));
      let checked;
      const doc = AgentSiteNotes.docOf(browser);
      try {
        checked = await AgentAct.fillable(browser, found.target, label, value);
      } catch (e) {
        // Fixed text: an error's message could carry the page's words past the untrusted header.
        console.error("vimma agent-fill:", e);
        checked = { refused: "this field could not be checked: call vimma_elements again" };
      }
      if ("refused" in checked) {
        // docs/specs/agent-site-notes.md behaviour 7: a password or one-time code only the user
        // has makes the site's sign-in line.
        if ("secret" in checked && (checked.secret === "password" || checked.secret === "code")) {
          void AgentSiteNotes.refused(browser, "sign-in", doc);
        }
        throw refuse("failed", new AgentError("failed", checked.refused));
      }
      steps.push({ label, target: found.target, value, name: checked.name, field: checked.field });
    }
    let submitting: {
      by: "click" | "form";
      target: HintTarget;
      submit: { method: string; action: string; fields: number };
    } | null = null;
    if (typeof submitArg === "string") {
      const found = AgentDrive.element(conn, browser, submitArg, { acts: true });
      if ("refused" in found) throw refuse("failed", new AgentError("failed", found.refused));
      let checked;
      try {
        checked = await AgentAct.clickable(browser, found.target, submitArg);
      } catch (e) {
        console.error("vimma agent-fill:", e);
        checked = { refused: "this element could not be checked: call vimma_elements again" };
      }
      if ("refused" in checked) throw refuse("failed", new AgentError("failed", checked.refused));
      if (!checked.element.submit) {
        throw refuse(
          "failed",
          new AgentError(
            "failed",
            `label "${submitArg}" is not a submit button: pass a submit button's label as ` +
              "submit, or true",
          ),
        );
      }
      // The question names the button's form: it must be the one whose fields are filled.
      const key = found.target.form?.key;
      if (!key || steps.some((s) => s.target.form?.key !== key)) {
        throw refuse(
          "failed",
          new AgentError(
            "failed",
            `label "${submitArg}" submits another form: pass as submit a button of the same ` +
              "form as the fields",
          ),
        );
      }
      submitting = { by: "click", target: found.target, submit: checked.element.submit };
    } else if (submitArg === true) {
      const first = steps[0];
      const key = first?.target.form?.key;
      if (!first || !key || steps.some((s) => s.target.form?.key !== key)) {
        throw refuse(
          "failed",
          new AgentError(
            "failed",
            "submit: true sends one form, and these fields are not all in one: fill one form's " +
              "fields at a time",
          ),
        );
      }
      const own = first.field.submit;
      if (!own) {
        throw refuse(
          "failed",
          new AgentError(
            "failed",
            "that form cannot be sent from here (its default button is disabled, or it only " +
              "closes a dialog): tell the user, who can send it in Vimma",
          ),
        );
      }
      submitting = { by: "form", target: first.target, submit: own };
    }
    if (submitting && submitting.submit.action.length >= ELEMENT_REPLY_CAPS.action) {
      throw refuse(
        "failed",
        new AgentError(
          "failed",
          "that form's destination is too long to show, so nothing was asked: tell the user, who " +
            "can send it in Vimma",
        ),
      );
    }
    // A fill may load a page (a change handler's, or the submit), which takes the load rate (F11).
    if (!loads.can(conn, Date.now())) {
      throw refuse("busy", rateDenied(loads, conn, "loads"));
    }
    let submit: { method: string; action: string; host: string; fields: number } | undefined;
    if (submitting) {
      let host = "";
      try {
        host = Services.io.newURI(submitting.submit.action).host;
      } catch {
        // no host to show in bold
      }
      submit = { ...submitting.submit, action: wf(submitting.submit.action), host: wf(host) };
    }
    const shownFields = steps.map((s) => ({
      label: s.label,
      name: wf(s.name),
      value: typeof s.value === "string" ? wf(s.value) : s.value,
    }));
    // agent-one-question behaviour 5: a fill that submits through a control that pays is refused
    // before any field is set, and the tab handed to the user; mcp-checkpoints Behaviour 4: what
    // else the form sends besides the fields this call fills.
    const pay = submitting
      ? await AgentAct.payment(browser, { target: submitting.target, by: submitting.by })
      : null;
    if (pay) {
      const label = typeof submitArg === "string" ? submitArg : (fields[0]?.label ?? "");
      throw refusePayment(conn, "vimma_fill", base, asked, pay, { label });
    }
    const sent = submitting
      ? withOtherFrames(
          await AgentAct.sent(
            submitting.target,
            submitting.by,
            steps.map((s) => s.target),
          ),
          await AgentAct.typedElsewhere(browser, submitting.target),
        )
      : null;
    // agent-one-question behaviour 6: a fill that would submit a form holding a secret the user
    // entered sets no field; the form is the user's to send.
    const secret = submitting ? secretSend(sent) : null;
    if (submitting && secret) {
      const label = typeof submitArg === "string" ? submitArg : (fields[0]?.label ?? "");
      const step = { target: submitting.target, text: "", kind: secret };
      throw refuseSecret(conn, "vimma_fill", base, asked, step, label);
    }
    const what = {
      ...base,
      fields: shownFields,
      detail: wf(fillDetail(shownFields, submitting?.submit)),
      ...(submit ? { submit } : {}),
      ...(sent ? { sent } : {}),
      ...(pay ? { pay } : {}),
      ...(pay ? await pageFacts(conn, asked.tab) : {}),
    };
    // Each site the fields belong to asks for itself, one after another.
    const sites = [...new Set(steps.map((s) => frameSite(s.target, asked.tab)))];
    const off = sites.filter((x) => !isTaskSite(conn, x));
    // agent-one-question behaviour 3: in the mode `start` the grant covers a fill that submits,
    // but for one into a frame, or to a destination, on the user's own hosts the task has not used
    // (behaviour 12), whose site asks first, once.
    const underGrant =
      !!submitting && granted(conn) && sendRunsUnderGrant(conn, submitting.submit.action);
    // F15: one yes sends what the question shows, so it must show every value whole; a send the
    // grant covers shows no question.
    if (submit && !underGrant && !fillFits(what)) {
      const message =
        "a fill that submits must show every value whole in its question, and this one does not fit: fill first with vimma_fill, then submit with fewer or shorter values, or activate the submit button";
      throw refuse("failed", new AgentError("failed", message), what);
    }
    // F15, mcp-checkpoints C1: a submission asks every time, also under a grant, and its yes
    // neither makes nor ends a grant. agent-task-sites T5: under a grant, text typed into a frame
    // of a site outside the task's asks once for that site.
    if (underGrant) {
      for (const site of off) await askAddress(conn, "agent-fill", what, state, rid, site);
      await ask(conn, "agent-fill", what, state, rid, { always: true, covered: true });
    } else if (submit) {
      await ask(conn, "agent-fill", what, state, rid, { always: true });
    } else {
      for (const site of off.length ? off : sites.slice(0, 1)) {
        await askAddress(conn, "agent-fill", what, state, rid, site);
      }
    }
    let found2;
    try {
      found2 = stillAsAsked(agent, id, what.url, conn);
    } catch (e) {
      throw refuse("changed", e, what);
    }
    const { win, tab } = found2;
    // Again after the question and the awaits before it: a hand-off may have come meanwhile.
    refuseHanded(conn, "vimma_fill", what, tab);
    if (inUse(tab.linkedBrowser)) throw refuse("in-use", denied("in-use"), what);
    const result = await actingStep(conn, tab.linkedBrowser, !!submitting, () =>
      AgentAct.fill(
        tab.linkedBrowser,
        steps.map((s) => ({
          label: s.label,
          target: s.target,
          value: s.value,
          expect: { field: s.field.field as string, type: s.field.type ?? null },
        })),
        {
          submit: submitting
            ? {
                by: submitting.by,
                target: submitting.target,
                // Only that submission is let through, to the method and destination asked about.
                submit: { method: submitting.submit.method, action: submitting.submit.action },
              }
            : null,
          inUse: () => inUse(tab.linkedBrowser),
          // agent-one-question behaviour 3 (M117): a select that submits its form as it changes
          // runs when the grant ran the fill unasked in the mode `start`.
          open: McpHost.askMode === "start" && granted(conn) && (underGrant || !submit),
          still: () => {
            try {
              stillAsAsked(agent, id, what.url, conn);
              return true;
            } catch {
              return false;
            }
          },
        },
      ),
    );
    /** M23, M28: a submission Vimma stopped is a row of its own, naming where it would have gone. */
    const noteBlocked = (host: string) =>
      AgentGate.note(
        conn,
        "vimma_fill",
        { ...what, detail: `${what.detail} · stopped a form to ${host}` },
        "stopped",
        "unasked submission",
      );
    if ("refused" in result) {
      if (result.blocked) noteBlocked(result.blocked);
      if (result.navigated) {
        // A page the fill's handlers loaded takes this connection's load rate all the same (F11).
        AgentDrive.drop(conn, tab.linkedBrowser);
        loads.take(conn, Date.now());
      }
      if (result.changed) {
        throw refuse("stopped", new AgentError("failed", result.refused), what, "changed");
      }
      throw refuse("failed", new AgentError("failed", result.refused), what);
    }
    if (result.navigated) {
      // The page the labels named is gone, and the load was this connection's.
      AgentDrive.drop(conn, tab.linkedBrowser);
      loads.take(conn, Date.now());
    }
    const now = WorkspaceStore.agent;
    if (!now || now.id !== agent.id || win.closed || !isAgentTab(win, tab, agent, conn)) {
      // The tab left the agent workspace during the fill: nothing of it is said.
      AgentGate.note(conn, "vimma_fill", what, "stopped", "changed");
      throw new AgentError(
        "failed",
        "the tab left the agent workspace during the fill: list the tabs again with vimma_tabs",
      );
    }
    if (result.blocked) noteBlocked(result.blocked);
    if (result.stopped) AgentGate.note(conn, "vimma_fill", what, "stopped", result.stopped);
    // The page after the fill, once it is ready: a page still loading is not listed (#584).
    const list = elements
      ? await stepList(conn, "vimma_fill", what, agent, win, tab, async () => notLoading(tab), {
          query,
          kinds,
          hrefs,
        })
      : null;
    // Then its overview (lean-page-reading Design 13), asked as a read of that page.
    const page = read
      ? await stepRead(
          conn,
          state,
          rid,
          "vimma_fill",
          what,
          agent,
          win,
          tab,
          async () => notLoading(tab),
          readBy,
        )
      : null;
    const answer = {
      url: pageUrl(tabUrl(tab)),
      title: pageTitle(tab, ELEMENTS_TITLE_MAX),
      ...list,
      ...page,
      filled: result.filled,
      ...(result.reset ? { reset: result.reset } : {}),
      loading: result.loading,
      navigated: result.navigated,
      ...(result.dialog ? { dialog: result.dialog } : {}),
      ...(result.blocked ? { blocked: result.blocked } : {}),
      ...(result.stopped ? { stopped: result.stopped } : {}),
    };
    // As a click's (stepAnswer's caller): what the matches acted on.
    if (matched) Object.assign(answer, { matched });
    return answer;
  },

  async "agent-close"(
    conn: ConnId,
    state: AgentConn,
    { tab: id }: AgentArgs["agent-close"],
    rid: number | undefined,
  ) {
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const what = { ...describeTab(asked.tab), index: asked.index };
    // agent-one-question behaviour 18: only a tab the session opened.
    refuseNotOwn(conn, what, asked.tab);
    // agent-one-question behaviour 7: the tab is the user's to finish.
    refuseHanded(conn, "vimma_close_tab", what, asked.tab);
    await ask(conn, "agent-close", what, state, rid);
    const { win, tab } = stillAsAsked(agent, id, what.url, conn);
    // Again after the question and the awaits before it: a hand-off may have come meanwhile.
    refuseNotOwn(conn, what, tab);
    refuseHanded(conn, "vimma_close_tab", what, tab);
    win.gBrowser.removeTab(tab, { closeWindowWithLastTab: false, skipPermitUnload: true });
    return { closed: true };
  },
};

/** The page commands' handlers, for agent-commands.mts alone (tools/layering/layers.ts). */
export const pageCommands = () => COMMANDS;
