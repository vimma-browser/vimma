/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// How Vimma ends a process it started: an agent CLI (agent/AgentCli.sys.mjs), and a ClamAV
// scanner when its run ends (ctl/AgentDownloads.sys.mjs). It only signals a ChildProcess its
// caller holds, through that process's worker, and starts nothing.

/** @typedef {"setTimeout"} LazyName */
const lazy = /** @type {Lazy<LazyName>} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/**
 * Ends a process: SIGTERM, then SIGKILL after `ms` (300, ChildProcess.kill's own default) if it
 * still runs; 0 sends SIGKILL at once. One that has exited is left alone. ChildProcess.kill does the same but drops the worker's answer
 * uncaught (BaseProcess.kill in subprocess_common.sys.mjs), and that answer is a rejection,
 * "Invalid process ID", when the process exited just before: the worker forgets a process once
 * it has exited and its pipes have closed, and this thread hears of the exit only when it
 * handles the worker's answer to its wait, which may still be queued (issue #1758). A process
 * can exit so at any stop: a run's stop closes its connection first (C9), and the CLI may quit
 * on that; a scanner may finish just as its time runs out.
 * @param {ChildProcess} proc @param {number} [ms]
 */
export function endProcess(proc, ms = 300) {
  if (proc.exitCode !== null) return;
  const { worker, id } = /** @type {ChildProcessInternals} */ (/** @type {unknown} */ (proc));
  /** @param {boolean} force */
  const signal = (force) => {
    if (proc.exitCode === null) worker.call("kill", [id, force]).catch(() => {});
  };
  signal(ms <= 0);
  if (ms > 0) lazy.setTimeout(() => signal(true), ms);
}
