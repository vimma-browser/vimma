/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The agent's submission blocker and step counts (docs/specs/mcp-forms.md F16; security.md M28;
// issue #1028): the marks of the tabs an agent stepped in, and the http-on-opening-request
// observer that cancels a submission the user was not asked about. One instance per parent
// process: import this module only by its relative path, so that every importer shares the
// marks with the one observer.

import { isLocalName } from "../core/agent-plan.mjs";
import type { HintTarget } from "./VimmaActors.sys.mjs";

/**
 * The one submission a question allowed: `channel` is 0 until the child of the step names the
 * request it started (`Vimma:AgentSubmitting`), and nothing is let through before that; `from`
 * is the remote type of that child's process; `since` is the number of the last step sent before
 * the allowance opened, so that a late claim of an earlier call's step names nothing.
 */
export type Allowed = {
  method: string;
  where: string;
  channel: number;
  since: number;
  from?: string;
};

/**
 * A submission the blocker cancelled, with the frame it was to load in, until it has ended there
 * (`stillEnding`).
 */
type Ending = { channel: nsIChannel; frame: CanonicalBrowsingContext };

/**
 * Agent tabs an agent just stepped in (docs/specs/mcp-forms.md F16; security.md M28), by their
 * browserId, which survives a move to another window: the top document of the step, the one
 * submission a question allowed during the running call (its method and destination without
 * query, and the channel id of the request the agent's step started, once its child names it),
 * the hosts of the submissions stopped since the step began, and the requests it stopped that may
 * not have ended yet (`stillEnding`).
 */
const submitMarks = new Map<
  number,
  {
    doc: number;
    allowed: Allowed | null;
    /** The site of the step's page while a step the grant ran is under way (`openMark`). */
    open: string | null;
    blocked: string[];
    ending: Ending[];
  }
>();
let submitObserver: typeof onRequest | null = null;

/** The number of the agent's last click or submission sent to a child (`nextStep`). */
let stepCount = 0;

/**
 * A new allowance for `method` to `where`, which only a step sent after it can claim.
 */
export function newAllowed(method: string, where: string): Allowed {
  return { method, where, channel: 0, since: stepCount };
}
/**
 * The agent's last click or submission sent to each frame's document, by its window global:
 * its element and its number, which the child says back if it skips it (issue #1028).
 */
const sentSteps = new WeakMap<WindowGlobalParent, { gen: number; id: number; step: number }>();
/**
 * The number of the last step each frame's document said it skipped (`Vimma:AgentSkipped`), by
 * its window global: once the page has gone, its child can no longer be asked how the step went
 * (issue #1028).
 */
const skippedSteps = new WeakMap<WindowGlobalParent, number>();

/**
 * A new number for the agent's click or submission on `target`, kept as that document's last
 * step: a skip said for an earlier one, however late, is not this one's.
 */
export function nextStep(target: HintTarget): number {
  const step = ++stepCount;
  sentSteps.set(target.wg, { gen: target.gen, id: target.id, step });
  return step;
}

/**
 * Whether the child of `target`'s document said it skipped the last step sent there, and that
 * step was on `target`. Read at the moment of asking: the message can arrive while the parent
 * waits on the child (agentClickOutcome).
 */
export function saidSkipped(target: HintTarget): boolean {
  const sent = sentSteps.get(target.wg);
  return (
    !!sent &&
    sent.gen === target.gen &&
    sent.id === target.id &&
    skippedSteps.get(target.wg) === sent.step
  );
}

/** A URI's destination as a submission is compared: scheme, host, port and path. */
export const whereOf = (uri: nsIURI): string => `${uri.prePath}${uri.filePath}`;

/**
 * Every navigating form submission's request passes here, in the parent, whatever started it
 * (a submit button, `requestSubmit`, a later `submit()`, any frame): in a tab an agent stepped
 * in, while its page is the one of the step, a submission without the user's activation is
 * cancelled unless it is the one the question allowed, to the method and destination it named.
 * The request carries its document's transient user activation, which an agent's click never
 * gives, so a submission with it is the user's, and it ends the mark.
 * The allowed one is known by its channel id, which the child of the step names before the
 * parent opens the request (agent-page.mts `#claimSubmission`) and Firefox gives the parent's
 * request too (`DocumentLoadListener::Open`): a page's submission to the same method and
 * destination, whenever its request is opened, is not it. It must also have been triggered from
 * that child's process (`triggeringRemoteType`, which the parent sets from the sender), so that a
 * form of a frame in another process, aimed at this one, is not it either. Checked as the parent
 * opens the request (issue #1484), before anything is sent.
 * @param subject  an nsISupports
 */
function onRequest(subject: unknown): void {
  let channel;
  try {
    // QueryInterface gives the object as the interface asked or throws, as a subject without it
    // does: either way the catch below.
    const qi = subject as { QueryInterface(iid: unknown): nsIHttpChannel };
    channel = qi.QueryInterface(Ci.nsIHttpChannel);
  } catch {
    return;
  }
  const info = channel.loadInfo;
  if (!info?.isFormSubmission) return;
  const top = info.browsingContext?.top;
  const id = top?.browserId;
  const mark = id ? submitMarks.get(id) : undefined;
  if (!top || !id || !mark) return;
  if (top.currentWindowGlobal?.innerWindowId !== mark.doc || info.hasValidUserGestureActivation) {
    forgetMark(id);
    return;
  }
  // A redirect of a submission that was let through (the allowed one, or the user's): its first
  // request was checked here, and the server has already received it.
  if (info.redirectChainIncludingInternalRedirects?.length) return;
  // docs/specs/agent-one-question.md behaviour 3, decision 5 (security.md M117): in the mode
  // `start`, a form the step's page submits by its own script during a step the grant ran
  // unasked runs as the step does, since no question would have asked about it; the mark closes
  // when the call ends. One from a frame of another site, or to one of the user's own hosts
  // other than the page's, is still cancelled: it is not the step's page's send.
  if (mark.open !== null && opensTo(info, uriOf(channel), mark.open)) return;
  const uri = channel.URI;
  const allowed = mark.allowed;
  if (
    allowed &&
    allowed.channel &&
    allowed.channel === channel.channelId &&
    allowed.from === info.triggeringRemoteType &&
    allowed.method === String(channel.requestMethod).toLowerCase() &&
    allowed.where === whereOf(uri)
  ) {
    mark.allowed = null;
    return;
  }
  channel.cancel(Cr.NS_BINDING_ABORTED);
  const frame = info.browsingContext as CanonicalBrowsingContext | null;
  if (frame) {
    // The latest of a frame alone: Firefox compares a form's load with its frame's current load
    // only (HTMLFormElement::IsSubmitting), which also keeps the list as short as the tab's frames.
    mark.ending = mark.ending.filter((e) => e.frame !== frame && ending(e));
    mark.ending.push({ channel, frame });
  }
  let host = "";
  try {
    host = String(uri.asciiHost);
  } catch {
    // no host to name
  }
  if (host && mark.blocked.length < 16) mark.blocked.push(host);
}

/** The mark of the tab of `browser`, if any. */
export function markOf(browser: MozBrowser | null | undefined) {
  const id = browser?.browsingContext?.browserId;
  return id === undefined ? undefined : submitMarks.get(id);
}

/** A channel's URI, or null when it has none to read. */
function uriOf(channel: nsIHttpChannel): nsIURI | null {
  try {
    return channel.URI;
  } catch {
    return null;
  }
}

/** The site of a host as the agent gate counts sites: its registrable domain, else the host. */
function siteOf(host: string): string {
  try {
    return Services.eTLD.getBaseDomainFromHost(host);
  } catch {
    return host;
  }
}

/**
 * Whether `host` is one of the user's own hosts (agent-sites.mts isOwnSite): a local name, an
 * address, or a name under no known public suffix.
 */
function ownHost(host: string): boolean {
  if (!host || isLocalName(host)) return true;
  try {
    return !Services.eTLD.getKnownPublicSuffixFromHost(host);
  } catch {
    return true;
  }
}

/**
 * Whether an open mark lets this submission through (M117): it comes from a document of the
 * step's page's site, and goes to a public site or to the page's own.
 */
function opensTo(info: nsILoadInfo, to: nsIURI | null, site: string): boolean {
  let from: string;
  try {
    from = siteOf(String(info.triggeringPrincipal?.asciiHost ?? ""));
  } catch {
    return false;
  }
  if (!from || from !== site) return false;
  let host: string;
  try {
    host = String(to?.asciiHost ?? "");
  } catch {
    return false;
  }
  if (!host) return false;
  return !ownHost(host) || siteOf(host) === site;
}

/**
 * Opens the mark of `top`'s tab for the step the grant ran unasked (M117), once the mark of
 * its document `doc` is set, never before: a mark that lands after its call gave up stays
 * closed.
 * @returns false when the tab has no mark of that document, or its page has no host
 */
export function openMark(top: CanonicalBrowsingContext, doc: number): boolean {
  const mark = submitMarks.get(top.browserId);
  if (!mark || mark.doc !== doc) return false;
  let host: string;
  try {
    host = String(top.currentWindowGlobal?.documentPrincipal?.asciiHost ?? "");
  } catch {
    return false;
  }
  if (!host) return false;
  mark.open = siteOf(host);
  return true;
}

/** @param id  a browserId whose mark ends; the observer goes with the last mark */
export function forgetMark(id: number): void {
  submitMarks.delete(id);
  if (!submitMarks.size && submitObserver) {
    Services.obs.removeObserver(submitObserver, "http-on-opening-request");
    submitObserver = null;
  }
}

/**
 * Marks the tab of `top` at its document `doc` (AgentActors.agentMark, once every frame's
 * activation is consumed), allowing `allowed`, the one submission the question named, if any.
 * @param doc  its top document's innerWindowId
 */
export function setMark(
  top: CanonicalBrowsingContext,
  doc: number,
  allowed: { method: string; action: string } | null,
): void {
  // Marks of tabs that closed or moved to another page are dropped here.
  for (const [id, mark] of submitMarks) {
    const other = BrowsingContext.getCurrentTopByBrowserId(id);
    if (other?.currentWindowGlobal?.innerWindowId !== mark.doc) submitMarks.delete(id);
  }
  if (!submitObserver) {
    submitObserver = onRequest;
    Services.obs.addObserver(submitObserver, "http-on-opening-request");
  }
  let where = null;
  if (allowed) {
    try {
      where = whereOf(Services.io.newURI(allowed.action));
    } catch {
      // not a URL: nothing is allowed
    }
  }
  submitMarks.set(top.browserId, {
    doc,
    allowed: allowed && where ? newAllowed(allowed.method, where) : null,
    open: null,
    blocked: [],
    // A submission stopped during an earlier call on this page may still be ending.
    ending: submitMarks.get(top.browserId)?.ending.filter(ending) ?? [],
  });
}

/**
 * Whether a cancelled submission has not yet ended in its frame. The parent winds it down with
 * the frame's process: its request tells its listeners first, then the parent hands the failure
 * to the frame's process, clears the frame's current load (`CanonicalBrowsingContext::
 * EndDocumentLoad`, in `DocumentLoadListener::FinishReplacementChannelSetup`), and only then does
 * the frame's own load stop, which its process reports to the parent's progress of the frame.
 * The progress said the load had started before the request was opened: the load group starts it
 * before the frame's process asks the parent to open the request, over the same IPC channel.
 */
const ending = (e: Ending): boolean =>
  e.channel.isPending() || (!e.frame.isDiscarded && !!e.frame.webProgress?.isLoadingDocument);

/**
 * Whether a submission the mark of the tab `id` cancelled in `frame` has not yet ended (issue
 * #1587). Until then the frame's page counts it as loading and Firefox refuses another submission
 * of the same form, the asked one included (`HTMLFormElement::DoSubmit`, "Preventing double form
 * submission": `IsSubmitting` compares the form's load with the frame's current load, which the
 * parent clears only when the cancelled one has ended). What the parent sends the frame's process
 * after this is false reaches it after that clear: both go over the same IPC channel.
 * Another frame's are not waited for: they cannot hold back a submission in this one.
 * @param id  a browserId
 */
export function stillEnding(id: number, frame: CanonicalBrowsingContext): boolean {
  const mark = submitMarks.get(id);
  if (!mark) return false;
  mark.ending = mark.ending.filter(ending);
  return mark.ending.some((e) => e.frame === frame);
}

/**
 * The child of `wg` names the request of the agent's submission it started (AgentActors.
 * agentSubmitting, `Vimma:AgentSubmitting`): the allowed submission of its tab is that request
 * alone. Taken only for the last step sent to that document, and once: a later claim, or one
 * from another frame, changes nothing.
 * @param data  `{ step, channel }`
 */
export function noteSubmitting(
  bc: CanonicalBrowsingContext | null | undefined,
  wg: WindowGlobalParent | null,
  data: unknown,
): void {
  const id = bc?.top?.browserId;
  const mark = id ? submitMarks.get(id) : undefined;
  if (!mark?.allowed || mark.allowed.channel || !wg) return;
  if (!data || typeof data !== "object" || !("step" in data) || !("channel" in data)) return;
  const { step, channel } = data;
  if (typeof step !== "number" || step !== sentSteps.get(wg)?.step) return;
  if (step <= mark.allowed.since) return;
  if (typeof channel !== "number" || !Number.isSafeInteger(channel) || channel <= 0) return;
  const from = wg.domProcess?.remoteType;
  if (!from) return;
  mark.allowed.channel = channel;
  mark.allowed.from = from;
}

/**
 * The child of `wg` skipped a step (AgentActors.agentSkipped): the allowed submission of its tab
 * is withdrawn, and the step's number kept for that document when it is the last one sent there.
 */
export function noteSkipped(
  bc: CanonicalBrowsingContext | null | undefined,
  wg: WindowGlobalParent | null,
  data: unknown,
): void {
  const id = bc?.top?.browserId;
  const mark = id ? submitMarks.get(id) : undefined;
  if (mark) mark.allowed = null;
  // Kept only for the last step sent there: a late skip of an earlier one changes nothing.
  const step = data && typeof data === "object" && "step" in data ? data.step : undefined;
  if (wg && typeof step === "number" && step === sentSteps.get(wg)?.step) {
    skippedSteps.set(wg, step);
  }
}
