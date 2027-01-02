/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The loaders vimma.js hands the host for the built-in agent's services
// (host/host-services.mts, docs/specs/startup-lazy-modules.md decision 5): the conversations, the
// agent CLIs, the API keys and the agent-download test, each imported when the host first uses
// it, so that handing them over loads none of them before the window's first paint. They live in
// a module rather than in vimma.js, because each window runs that script: a loader of its own
// would differ from the first window's, which the registry refuses, and the first window's would
// keep that window's global alive after it closed. The host may not name agent/ or ctl/
// (ADR-026), so their URLs are here, one layer up.

type LazyName = "AgentChat" | "AgentCli" | "AgentDownloads" | "AgentKeys";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
  AgentChat: "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
  AgentCli: "chrome://browser/content/vimma/agent/AgentCli.sys.mjs",
  AgentDownloads: "chrome://browser/content/vimma/ctl/AgentDownloads.sys.mjs",
  AgentKeys: "chrome://browser/content/vimma/agent/AgentKeys.sys.mjs",
});

export const AgentLoaders = Object.freeze({
  agentChat: () => lazy.AgentChat,
  agentCli: () => lazy.AgentCli,
  agentKeys: () => lazy.AgentKeys,
  isAgentDownload: () => lazy.AgentDownloads.isAgentDownload,
});
