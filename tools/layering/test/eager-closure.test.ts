/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The modules vimma.js loads before the window's first paint, without a browser
// (docs/specs/startup-lazy-modules.md, decision 13): the same record the startup mochitest
// (browser_vimma_startup_modules.ts) holds a real start to, read from the import graph.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { eagerClosure, startupModules } from "../eager-closure.ts";
import type { Edge } from "../model.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const RECORD = "tests/browser/startup-modules.json";
/** The one module of about/ the window loads: it registers the four about pages. */
const REGISTRAR = "about/about-pages.sys.mjs";
/** The one module of agent/ the window loads: the loaders it hands the host. */
const AGENT_LOADERS = "agent/host-loaders.mjs";
/** The built-in agent's window, built on `:agent` (delivery 4). */
const CHAT_WINDOW = "ui/agent-chat.mjs";
/** The update message and question, registered once the window is up (delivery 4). */
const UPDATE_LINE = "host/update-ui.mjs";
/**
 * The agent workspace's page guards and what they import, which stay before the first paint
 * (decisions 6.6 and 11): the only modules of ctl/ the window loads.
 */
const PAGE_GUARDS = new Set([
  "ctl/AgentPages.sys.mjs",
  "ctl/AgentDownloads.sys.mjs",
  "ctl/agent-errors.mjs",
]);
/** Started by the after-startup step (decision 1, delivery 5), and loaded by it or later. */
const AFTER_STARTUP = new Set(["services/ApiHost.sys.mjs", "services/ApiRecorder.sys.mjs"]);

interface Ratchet {
  limit: number;
  modules: string[];
}

const edge = (from: string, to: string, kind: Edge["kind"] = "eager"): Edge => ({
  from,
  to,
  kind,
  line: 1,
});

describe("eagerClosure", () => {
  test("follows eager imports and names the chain that reached each module", () => {
    const reached = eagerClosure(
      [
        edge("vimma.js", "host/VimmaHost.sys.mjs"),
        edge("host/VimmaHost.sys.mjs", "core/keymap.mjs"),
        edge("core/keymap.mjs", "core/keys.mjs"),
      ],
      "vimma.js",
    );
    expect(reached.get("core/keys.mjs")).toEqual([
      "vimma.js",
      "host/VimmaHost.sys.mjs",
      "core/keymap.mjs",
      "core/keys.mjs",
    ]);
    expect([...reached.keys()].sort()).toEqual([
      "core/keymap.mjs",
      "core/keys.mjs",
      "host/VimmaHost.sys.mjs",
    ]);
  });

  test("skips lazy imports, folders and the modules it is told to leave out", () => {
    const reached = eagerClosure(
      [
        edge("vimma.js", "agent/AgentChat.sys.mjs", "lazy"),
        edge("vimma.js", "ui/"),
        edge("vimma.js", "services/StartupSnapshot.sys.mjs"),
        edge("vimma.js", "ui/status-bar.mjs"),
      ],
      "vimma.js",
      new Set(["services/StartupSnapshot.sys.mjs"]),
    );
    expect([...reached.keys()]).toEqual(["ui/status-bar.mjs"]);
  });

  test("gives the shortest chain when a module is reached twice", () => {
    const reached = eagerClosure(
      [
        edge("vimma.js", "a.mjs"),
        edge("a.mjs", "b.mjs"),
        edge("b.mjs", "c.mjs"),
        edge("vimma.js", "c.mjs"),
      ],
      "vimma.js",
    );
    expect(reached.get("c.mjs")).toEqual(["vimma.js", "c.mjs"]);
  });
});

describe("the modules vimma.js loads before the first paint", () => {
  const both = JSON.parse(readFileSync(join(ROOT, RECORD), "utf8")) as {
    eager: Ratchet;
    firstPaint: Ratchet;
  };
  const record = both.eager;
  const reached = startupModules(ROOT);

  test("the_modules_reachable_from_vimma_js_stay_under_the_ratchet", () => {
    const known = new Set(record.modules);
    const added = [...reached]
      .filter(([m]) => !known.has(m))
      .map(([m, chain]) => `${m}, loaded by ${chain.join(" > ")}`);
    expect(
      added,
      `modules now load before the first paint that ${RECORD} does not list: load them where ` +
        "they are first used (docs/specs/startup-lazy-modules.md, decision 4), or add them to its eager list and raise its " +
        "limit, with the reason in the commit body",
    ).toEqual([]);
    expect(
      reached.size,
      `more modules before the first paint than ${RECORD} allows`,
    ).toBeLessThanOrEqual(record.limit);
  });

  // Behaviour 3, for the about pages (decision 3, delivery 2): the window registers them through
  // the registrar alone, and a page's own module loads when the page or `:bug` first needs it.
  test("no_about_page_or_tutor_module_loads_before_the_first_paint", () => {
    const pages = [...reached]
      .filter(([m]) => (m.startsWith("about/") && m !== REGISTRAR) || m.startsWith("tutor/"))
      .map(([m, chain]) => `${m}, loaded by ${chain.join(" > ")}`);
    expect(pages).toEqual([]);
    expect(reached.has(REGISTRAR), "the about pages are registered before the first paint").toBe(
      true,
    );
  });

  // Behaviour 3, for the built-in agent (decision 5, delivery 3): the window hands the host
  // loaders, so the conversations, the CLI and the API keys load when first used or after
  // startup.
  test("no_agent_chat_or_keys_module_loads_before_the_first_paint", () => {
    const agent = [...reached]
      .filter(([m]) => m.startsWith("agent/") && m !== AGENT_LOADERS)
      .map(([m, chain]) => `${m}, loaded by ${chain.join(" > ")}`);
    expect(agent).toEqual([]);
  });

  // Delivery 4 (decision 4): the window builds the agent's chat window and registers the update
  // line on first use or once it is up, so neither module loads before the first paint.
  test("no_agent_chat_window_or_update_line_module_loads_before_the_first_paint", () => {
    const later = [...reached]
      .filter(([m]) => m === CHAT_WINDOW || m === UPDATE_LINE)
      .map(([m, chain]) => `${m}, loaded by ${chain.join(" > ")}`);
    expect(later).toEqual([]);
  });

  // Behaviour 3 and decision 6 (delivery 5): the control server, the agent console and CLI, the
  // update client, the setup's offer and recorded APIs start in the after-startup step, so none
  // of their modules loads before the first paint; the page guards stay (decision 11).
  test("no_control_server_update_setup_or_api_module_loads_before_the_first_paint", () => {
    const later = [...reached]
      .filter(
        ([m]) =>
          (m.startsWith("ctl/") && !PAGE_GUARDS.has(m)) ||
          (m.startsWith("agent/") && m !== AGENT_LOADERS) ||
          m.startsWith("updates/") ||
          m.startsWith("setup/") ||
          AFTER_STARTUP.has(m),
      )
      .map(([m, chain]) => `${m}, loaded by ${chain.join(" > ")}`);
    expect(later).toEqual([]);
    for (const m of PAGE_GUARDS) {
      expect(reached.has(m), `${m} guards the agent workspace from the first paint`).toBe(true);
    }
  });

  test("the ratchet is lowered when modules leave the first paint", () => {
    const gone = record.modules.filter((m) => !reached.has(m));
    expect(gone, `no longer loaded before the first paint: remove them from ${RECORD}`).toEqual([]);
    expect(
      record.limit,
      `${reached.size} modules load before the first paint: lower the eager limit in ${RECORD}`,
    ).toBe(reached.size);
  });

  // The mochitest only fails when a start loads more than firstPaint allows, so a limit left high
  // after modules left would let others take their place unseen.
  test("the first paint's record is lowered with the eager one", () => {
    const firstPaint = new Set(both.firstPaint.modules);
    expect(
      record.modules.filter((m) => !firstPaint.has(m)),
      `eager modules missing from the firstPaint list of ${RECORD}`,
    ).toEqual([]);
    expect(
      both.firstPaint.limit,
      `the firstPaint limit of ${RECORD} is the length of its list`,
    ).toBe(both.firstPaint.modules.length);
  });
});
