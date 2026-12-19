/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/config-imports.md, "Reading and reloading", "Errors" and "Vimma's own writes".
// config.toml's `import` line: every file is read and polled,
// an error in any of them keeps the whole config in force and is shown with its file,
// `:source <file>` follows that file's imports, and Vimma's writers judge the merged config but
// write only config.toml (or routes.toml, bookmarks.toml), never an imported file.

"use strict";

/* global waitUntil, runCommandLine, waitForNotice, shownNoticeText -- from head.js */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { VimmaUpdates } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/updates/VimmaUpdates.sys.mjs",
);
const { SetupHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/setup/SetupHost.sys.mjs",
);
const { addBookmark } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/bookmark-ops.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);

const { AboutVimma } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/about/AboutVimma.sys.mjs",
);

const PAGE = "https://example.com/";

function segText(id: string) {
  return (
    document.getElementById("vimma-statusbar")?.querySelector(`[data-segment="${id}"]`)
      ?.textContent ?? null
  );
}

const step = () => ConfigHost.config?.scroll.step;
const newTab = () => ConfigHost.config?.keys.new_tab;

/** Runs python3 with `code` and `args`: nsIFile makes no links and no FIFOs. */
async function python(code: string, ...args: string[]) {
  const proc = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
  const py = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  py.initWithPath("/usr/bin/python3");
  proc.init(py);
  const argv = ["-c", code, ...args];
  const topic = await new Promise((resolve) =>
    proc.runAsync(argv, argv.length, { observe: (_s, t) => resolve(t) }),
  );
  Assert.equal(topic, "process-finished", `python3 ${args.join(" ")}`);
}

const symlink = (target: string, link: string) =>
  python("import os,sys; os.symlink(sys.argv[1], sys.argv[2])", target, link);
const mkfifo = (path: string) => python("import os,sys; os.mkfifo(sys.argv[1], 0o600)", path);

/**
 * A throwaway folder whose config.toml is in force for `task`, with the timer's poll held off:
 * the task polls by hand, so that one poll means one.
 */
async function withConfig(
  task: (paths: { dir: string; config: string; at: (name: string) => string }) => Promise<void>,
  { config = "config.toml" } = {},
) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-config-imports");
  const at = (name: string) => PathUtils.join(dir, ...name.split("/"));
  const paths = { dir, config: at(config), at };
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", paths.config],
      ["vimma.config.pollMs", 600000],
    ],
  });
  try {
    await ConfigHost.reload();
    await task(paths);
  } finally {
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await IOUtils.remove(dir, { recursive: true });
  }
}

add_task(async function setup() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  registerCleanupFunction(() => BrowserTestUtils.removeTab(tab));
});

add_task(async function an_imported_file_applies_and_its_change_reloads_within_the_poll() {
  await withConfig(async ({ config, at }) => {
    await IOUtils.writeUTF8(at("keys.toml"), '[keys]\nnew_tab = "prefix+m"\n');
    await IOUtils.writeUTF8(config, 'import = ["keys.toml"]\n\n[scroll]\nstep = 5\n');
    await ConfigHost.poll();
    Assert.equal(newTab(), "prefix+m", "the imported file applies");
    Assert.equal(step(), 5, "with config.toml's own lines");
    Assert.deepEqual(ConfigHost.errors, [], "without an error");

    // Only the imported file changes: the poll sees it.
    await IOUtils.writeUTF8(at("keys.toml"), '[keys]\nnew_tab = "prefix+y"\n');
    await ConfigHost.poll();
    Assert.equal(newTab(), "prefix+y", "the change applies at the next poll");
    Assert.equal(step(), 5, "config.toml's lines stay");

    // The timer's own poll, as a user's edit meets it.
    await IOUtils.writeUTF8(at("keys.toml"), '[keys]\nnew_tab = "prefix+u"\n');
    await SpecialPowers.pushPrefEnv({ set: [["vimma.config.pollMs", 100]] });
    await waitUntil(() => newTab() === "prefix+u", "the timer's poll reads the imported file");
    await SpecialPowers.popPrefEnv();
  });
});

add_task(async function an_optional_file_that_appears_is_applied() {
  await withConfig(async ({ config, at }) => {
    await IOUtils.writeUTF8(config, 'import = ["?local.toml"]\n\n[scroll]\nstep = 5\n');
    await ConfigHost.poll();
    Assert.equal(step(), 5, "an absent optional file is left out");
    Assert.deepEqual(ConfigHost.errors, [], "silently");
    Assert.deepEqual(ConfigHost.warnings, [], "without a warning");

    await IOUtils.writeUTF8(at("local.toml"), '[keys]\nnew_tab = "prefix+m"\n');
    await ConfigHost.poll();
    Assert.equal(newTab(), "prefix+m", "the file that appears applies at the next poll");

    // Gone for good (two polls): left out again, still without an error.
    await IOUtils.remove(at("local.toml"));
    await ConfigHost.poll();
    await ConfigHost.poll();
    Assert.equal(newTab(), undefined, "its keys are gone");
    Assert.deepEqual(ConfigHost.errors, [], "and nothing is said");
  });
});

add_task(async function an_imported_file_replaced_by_an_editor_causes_no_error() {
  await withConfig(async ({ config, at }) => {
    await IOUtils.writeUTF8(at("keys.toml"), '[keys]\nnew_tab = "prefix+m"\n');
    await IOUtils.writeUTF8(config, 'import = ["keys.toml"]\n');
    await ConfigHost.poll();
    Assert.equal(newTab(), "prefix+m", "sanity: the imported file applies");

    // An editor that saves by removing and writing anew: gone for one poll.
    await IOUtils.remove(at("keys.toml"));
    await ConfigHost.poll();
    Assert.deepEqual(ConfigHost.errors, [], "one poll without the file says nothing");
    Assert.equal(newTab(), "prefix+m", "and the config stays");

    await IOUtils.writeUTF8(at("keys.toml"), '[keys]\nnew_tab = "prefix+y"\n');
    await ConfigHost.poll();
    Assert.equal(newTab(), "prefix+y", "the file written again applies");
    Assert.deepEqual(ConfigHost.errors, [], "without an error");

    // Gone for two polls: a required file is missing, an error at config.toml's line.
    await IOUtils.remove(at("keys.toml"));
    await ConfigHost.poll();
    await ConfigHost.poll();
    await waitUntil(
      () => segText("error") === "config.toml:1: import: keys.toml: no such file",
      "the status bar names the missing file",
    );
    Assert.equal(newTab(), "prefix+y", "and the whole config in force stays");
  });
});

add_task(async function config_toml_gone_for_one_poll_while_an_import_changes_keeps_the_config() {
  await withConfig(async ({ config, at }) => {
    await IOUtils.writeUTF8(at("keys.toml"), '[keys]\nnew_tab = "prefix+m"\n');
    await IOUtils.writeUTF8(config, 'import = ["keys.toml"]\n\n[updates]\ncheck = false\n');
    await ConfigHost.poll();
    await waitUntil(() => !VimmaUpdates.status().enabled, "sanity: config.toml's opt-out applies");

    // A dotfile tool rewriting the folder: config.toml gone and an import changed in one poll.
    await IOUtils.remove(config);
    await IOUtils.writeUTF8(at("keys.toml"), '[keys]\nnew_tab = "prefix+y"\n');
    await ConfigHost.poll();
    Assert.equal(ConfigHost.file, "read", "config.toml is not called missing after one poll");
    Assert.equal(newTab(), "prefix+m", "the config in force stays");
    Assert.ok(!VimmaUpdates.status().enabled, "and update checks stay off");

    await IOUtils.writeUTF8(config, 'import = ["keys.toml"]\n\n[updates]\ncheck = false\n');
    await ConfigHost.poll();
    Assert.equal(newTab(), "prefix+y", "back: both files apply");
  });
  await waitUntil(() => VimmaUpdates.status().enabled, "the test's defaults turn them on again");
});

add_task(async function an_unreadable_imported_file_is_an_error_and_holds_update_checks() {
  // root reads a file whatever its mode.
  if (Services.env.get("USER") === "root") return;
  await withConfig(async ({ config, at }) => {
    await IOUtils.writeUTF8(at("private.toml"), "[updates]\ncheck = false\n");
    await IOUtils.writeUTF8(config, 'import = ["private.toml"]\n');
    await ConfigHost.poll();
    await waitUntil(() => !VimmaUpdates.status().enabled, "sanity: the imported opt-out applies");

    await IOUtils.setPermissions(at("private.toml"), 0o000);
    await ConfigHost.poll();
    await waitUntil(
      () =>
        segText("error") ===
        "config.toml:1: import: private.toml: cannot be read (no permission); not read",
      "the status bar says the imported file cannot be read",
    );
    Assert.ok(!VimmaUpdates.status().enabled, "checks stay off");
    await IOUtils.setPermissions(at("private.toml"), 0o600);
    await ConfigHost.poll();
    await waitUntil(() => segText("error") === null, "readable again: the error is gone");
  });
  await waitUntil(() => VimmaUpdates.status().enabled, "the test's defaults turn them on again");
});

add_task(async function an_error_in_an_imported_file_keeps_the_whole_config_and_names_the_file() {
  await withConfig(async ({ config, at }) => {
    await IOUtils.writeUTF8(at("keys.toml"), '[keys]\nnew_tab = "prefix+m"\n');
    await IOUtils.writeUTF8(config, 'import = ["keys.toml"]\n\n[scroll]\nstep = 5\n');
    await ConfigHost.poll();
    Assert.equal(newTab(), "prefix+m", "sanity: the files apply");

    await IOUtils.writeUTF8(config, 'import = ["keys.toml"]\n\n[scroll]\nstep = 9\n');
    await IOUtils.writeUTF8(at("keys.toml"), '# keys\n[keys]\nnew_tabb = "prefix+y"\n');
    await ConfigHost.poll();
    await waitUntil(
      () => segText("error")?.startsWith("keys.toml:3: keys.new_tabb: unknown action"),
      "the status bar names the imported file and its line",
    );
    Assert.equal(step(), 5, "config.toml's change waits with it: nothing applies in part");
    Assert.equal(newTab(), "prefix+m", "the config in force stays");
    Assert.equal(ConfigHost.errors[0]?.filePath, at("keys.toml"), "the error has the path");

    await IOUtils.writeUTF8(at("keys.toml"), '[keys]\nnew_tab = "prefix+y"\n');
    await ConfigHost.poll();
    await waitUntil(() => segText("error") === null, "fixed: the error is gone");
    Assert.equal(step(), 9, "and both files apply");
    Assert.equal(newTab(), "prefix+y");
  });
});

add_task(async function a_near_miss_of_import_is_an_error_and_its_files_are_not_read() {
  await withConfig(async ({ config, at }) => {
    await IOUtils.writeUTF8(config, "[scroll]\nstep = 5\n");
    await ConfigHost.poll();
    await IOUtils.writeUTF8(at("keys.toml"), '[keys]\nnew_tab = "prefix+m"\n');
    await IOUtils.writeUTF8(config, 'imports = ["keys.toml"]\n\n[scroll]\nstep = 6\n');
    await ConfigHost.poll();
    await waitUntil(
      () =>
        segText("error") ===
        'config.toml:1: imports: unknown key "imports" (did you mean "import"?)',
      "the status bar says the line is not import",
    );
    Assert.equal(step(), 5, "the config in force stays");
    Assert.equal(newTab(), undefined, "and the file it names is not read");
  });
});

add_task(async function a_missing_required_file_never_turns_update_checks_on() {
  await withConfig(async ({ config, at }) => {
    await IOUtils.writeUTF8(at("private.toml"), "[updates]\ncheck = false\n");
    await IOUtils.writeUTF8(config, 'import = ["private.toml"]\n');
    await ConfigHost.poll();
    await waitUntil(() => !VimmaUpdates.status().enabled, "the imported opt-out applies");

    await IOUtils.remove(at("private.toml"));
    await ConfigHost.poll();
    await ConfigHost.poll();
    await waitUntil(() => ConfigHost.errors.length > 0, "the missing file is an error");
    Assert.ok(!VimmaUpdates.status().enabled, "checks stay off");

    // A change to config.toml while the file is missing: still never on.
    await IOUtils.writeUTF8(config, 'import = ["private.toml"]\n\n[scroll]\nstep = 5\n');
    await ConfigHost.poll();
    Assert.ok(ConfigHost.errors.length > 0, "still an error");
    Assert.ok(!VimmaUpdates.status().enabled, "checks stay off");
  });
  await waitUntil(() => VimmaUpdates.status().enabled, "the test's defaults turn them on again");
});

add_task(async function source_with_a_file_follows_its_imports() {
  await withConfig(async ({ config, at }) => {
    await IOUtils.writeUTF8(config, "[scroll]\nstep = 5\n");
    await ConfigHost.poll();
    await IOUtils.makeDirectory(at("try"));
    await IOUtils.writeUTF8(at("try/keys.toml"), '[keys]\nnew_tab = "prefix+m"\n');
    await IOUtils.writeUTF8(at("try/other.toml"), 'import = ["keys.toml"]\n');

    await runCommandLine(`source ${at("try/other.toml")}`);
    await waitForNotice("sourced other.toml");
    Assert.equal(newTab(), "prefix+m", "the sourced file's import, beside it, applies");
    Assert.notEqual(step(), 5, "and nothing of config.toml");

    // A plain :source reads config.toml and its own imports again.
    await runCommandLine("source");
    await waitForNotice("sourced config.toml");
    Assert.equal(step(), 5, "config.toml is in force again");
    Assert.equal(newTab(), undefined);

    // A sourced file whose import is missing is refused, with the line that names it.
    await IOUtils.writeUTF8(at("try/broken.toml"), 'import = ["gone.toml"]\n');
    await ConfigHost.reload(at("try/broken.toml"));
    await waitUntil(
      () => segText("error") === "broken.toml:1: import: gone.toml: no such file",
      "the status bar names the sourced file's line",
    );
    Assert.equal(step(), 5, "the config in force stays");
  });
});

add_task(async function a_fifo_named_by_import_is_not_read() {
  await withConfig(async ({ config, at }) => {
    await mkfifo(at("fifo.toml"));
    await IOUtils.writeUTF8(config, 'import = ["fifo.toml"]\n\n[scroll]\nstep = 5\n');
    await ConfigHost.poll();
    await waitUntil(
      () => segText("error") === "config.toml:1: import: fifo.toml: not a regular file; not read",
      "a FIFO is refused, never opened",
    );
    // Polled again without blocking: a poll that opened it would never end.
    await ConfigHost.poll();
    Assert.notEqual(step(), 5, "the config is refused");
  });
});

add_task(async function a_symlinked_folder_resolves_relative_imports_beside_the_link() {
  await withConfig(
    async ({ dir, at }) => {
      // A stow-style folder: config.toml is a link into a dotfiles folder, and a relative import
      // is found beside the link, not beside its target.
      await IOUtils.makeDirectory(at("dotfiles"));
      await IOUtils.makeDirectory(at("vimma"));
      await IOUtils.writeUTF8(at("dotfiles/config.toml"), 'import = ["keys.toml"]\n');
      await IOUtils.writeUTF8(at("dotfiles/keys.toml"), '[keys]\nnew_tab = "prefix+y"\n');
      await IOUtils.writeUTF8(at("vimma/keys.toml"), '[keys]\nnew_tab = "prefix+m"\n');
      await symlink(at("dotfiles/config.toml"), PathUtils.join(dir, "vimma", "config.toml"));
      await ConfigHost.poll();
      Assert.equal(newTab(), "prefix+m", "keys.toml beside the link applies");
    },
    { config: "vimma/config.toml" },
  );
});

/** A config.toml that loads only with cmds.toml: a key runs a command cmds.toml defines. */
const CMDS = '[commands]\ngo = "tabline"\n';
const CROSS = '[modal.normal]\n"<C-p>" = ":go"\n';
const read = (path: string) => IOUtils.readUTF8(path);

add_task(async function the_setup_writes_config_toml_and_the_value_is_in_force() {
  await withConfig(async ({ config, at }) => {
    const ui = '[ui]\ntabline = "always"\n';
    await IOUtils.writeUTF8(at("cmds.toml"), CMDS);
    await IOUtils.writeUTF8(at("ui.toml"), ui);
    await IOUtils.writeUTF8(config, `import = ["cmds.toml", "ui.toml"]\n\n${CROSS}`);
    await ConfigHost.poll();
    Assert.deepEqual(ConfigHost.errors, [], "sanity: the files load together");

    const browser = gBrowser.selectedBrowser;
    const view = (await SetupHost.stepView(browser, "tab_line")) as {
      choices: { label: string }[];
      selected: number;
      blocked: string | null;
      serial: number;
    };
    Assert.equal(view.blocked, null, "config.toml loads with its imports: the step may write");
    Assert.equal(
      view.choices[view.selected]?.label,
      "Always",
      "the value in force is the imported file's",
    );
    const off = view.choices.findIndex((c) => c.label === "Off");
    const saved = await SetupHost.saveStep(browser, "tab_line", off, view.serial);
    Assert.ok("written" in saved, `the step writes: ${JSON.stringify(saved)}`);
    Assert.equal(await read(at("ui.toml")), ui, "the imported file is never written");
    Assert.stringContains(await read(config), 'tabline = "off"', "config.toml takes the line");
    Assert.equal(ConfigHost.config?.ui.tabline, "off", "and its value is in force");

    // An error in an imported file: the step names that file, and enter writes nothing.
    // (A bad `tabline` would not do: config.toml's own line now replaces it before validation.)
    await IOUtils.writeUTF8(at("ui.toml"), '[ui]\ntabline = "always"\ntabline_width = 999\n');
    await ConfigHost.poll();
    const broken = (await SetupHost.stepView(browser, "tab_line")) as typeof view;
    Assert.stringContains(broken.blocked ?? "", `${at("ui.toml")}:3: ui.tabline_width:`);
    Assert.ok(
      broken.blocked?.endsWith(". config.toml is not written until ui.toml loads."),
      `the line names the file that must load: ${broken.blocked}`,
    );
    const before = await read(config);
    const always = broken.choices.findIndex((c) => c.label === "Always");
    const refused = await SetupHost.saveStep(browser, "tab_line", always, broken.serial);
    Assert.deepEqual(refused, { error: "ui.toml does not load; fix it first" }, "refused");
    Assert.equal(await read(config), before, "nothing written");

    // The setup's writer itself, as every other step reaches it.
    Assert.stringContains(
      (await ConfigHost.setConfigKeys([{ table: "scroll", key: "step", value: 7 }])) ?? "",
      "ui.toml does not load now; fix it first: ui.toml:3: ui.tabline_width:",
    );
    Assert.equal(await read(config), before, "still nothing written");
  });
});

add_task(async function a_list_from_an_imported_file_is_refused_with_the_file_and_lines() {
  await withConfig(async ({ config, at }) => {
    const agent = [
      "[[agent.providers]]",
      'name = "work"',
      'kind = "openai"',
      'endpoint = "https://llm.example/v1"',
      'model = "m1"',
      "",
    ].join("\n");
    const keys = '[sites."example.com"]\nunbind = ["j"]\n';
    const text = `import = ["agent.toml", "keys.toml", "cmds.toml"]\n\n${CROSS}`;
    await IOUtils.writeUTF8(at("agent.toml"), agent);
    await IOUtils.writeUTF8(at("keys.toml"), keys);
    await IOUtils.writeUTF8(at("cmds.toml"), CMDS);
    await IOUtils.writeUTF8(config, text);
    await ConfigHost.poll();
    Assert.deepEqual(ConfigHost.errors, [], "sanity: the files load together");

    // The built-in agent's setup: a new provider would join the imported list.
    const r = await ConfigHost.addAgentProvider(
      {
        name: "local",
        kind: "openai",
        endpoint: "http://localhost:11434/v1",
        model: "llama3",
      } as Parameters<typeof ConfigHost.addAgentProvider>[0],
      { makeDefault: false },
    );
    Assert.deepEqual(
      r,
      {
        error:
          `[[agent.providers]] is in ${at("agent.toml")}; nothing written; add there by hand: ` +
          '[[agent.providers]] / name = "local" / kind = "openai" / ' +
          'endpoint = "http://localhost:11434/v1" / model = "llama3" / vision = false',
      },
      "refused with the file and the lines",
    );

    // :siteunbind --save and :sitebind --delete on the list keys.toml holds.
    await runCommandLine("siteunbind --save f");
    await waitForNotice(
      `:siteunbind --save: [sites."example.com"] unbind is in ${at("keys.toml")}; nothing ` +
        'written; change it there by hand: [sites."example.com"] unbind = ["j", "f"]',
    );
    await runCommandLine("sitebind --delete j");
    await waitForNotice(
      `:sitebind --delete: [sites."example.com"] unbind is in ${at("keys.toml")}; nothing ` +
        'written; change it there by hand: [sites."example.com"] unbind = []',
    );
    Assert.equal(await read(at("agent.toml")), agent, "agent.toml is never written");
    Assert.equal(await read(at("keys.toml")), keys, "keys.toml is never written");
    Assert.equal(await read(config), text, "nor config.toml");

    // A list config.toml holds is written there as before, and wins.
    const own = `${text}\n[sites."example.com"]\nunbind = ["k"]\n`;
    await IOUtils.writeUTF8(config, own);
    await ConfigHost.poll();
    await runCommandLine("siteunbind --save f");
    await waitForNotice(/saved/);
    Assert.stringContains(await read(config), 'unbind = ["k", "f"]', "config.toml takes it");
    Assert.equal(await read(at("keys.toml")), keys, "keys.toml still untouched");
  });
});

add_task(async function route_add_and_the_bookmarks_write_back_never_write_an_imported_file() {
  await withConfig(async ({ config, at }) => {
    await IOUtils.writeUTF8(at("cmds.toml"), CMDS);
    await IOUtils.writeUTF8(config, `import = ["cmds.toml"]\n\n${CROSS}`);
    await ConfigHost.poll();
    Assert.deepEqual(ConfigHost.errors, [], "sanity: the files load together");

    // config.toml loads only with cmds.toml: the rule is judged on the merge and lands there.
    Assert.deepEqual(
      await ConfigHost.addRoute({ domain: "example.org", workspace: "work" }),
      { added: "config.toml" },
      ":route add writes config.toml",
    );
    Assert.stringContains(await read(config), '[[routes]]\ndomain = "example.org"');
    Assert.equal(await read(at("cmds.toml")), CMDS, "cmds.toml is never written");
    Assert.deepEqual(ConfigHost.errors, [], "and the files still load");

    // The bookmarks write-back: config.toml's inline table takes the bookmark.
    const live = WindowWorkspaces.get(window) as LiveWorkspaces;
    const name = (
      WorkspaceStore.definitions.workspaces.find((d) => d.id === live.model.active) as {
        name: string;
      }
    ).name;
    const mirror = ConfigHost.bookmarksFile;
    const table = `[bookmarks]\nwrite_back = "vimma"\n[bookmarks.${JSON.stringify(name)}]\n`;
    await IOUtils.writeUTF8(
      config,
      `import = ["cmds.toml"]\n\n${CROSS}\n${table}"a" = "https://example.com/a"\n`,
    );
    await ConfigHost.reload();
    await mirror.settledRuns();
    try {
      const said = await addBookmark(window, "inline", { url: `${PAGE}?inline`, title: "x" });
      Assert.equal(said, "bookmarked: inline", "the bookmark is written");
      await mirror.settledRuns();
      Assert.stringContains(await read(config), '"inline" = "https://example.com/?inline"');
      Assert.equal(await read(at("cmds.toml")), CMDS, "cmds.toml is never written");
    } finally {
      await mirror.forget();
      for (const parent of [PlacesUtils.bookmarks.toolbarGuid, PlacesUtils.bookmarks.menuGuid]) {
        const tree = (await PlacesUtils.promiseBookmarksTree(parent)) as {
          children?: { guid: string }[];
        };
        for (const c of tree.children ?? []) await PlacesUtils.bookmarks.remove(c.guid);
      }
    }
  });
});

/** The guid of the top folder `title` the bookmarks mirror made, or null. */
async function topFolder(title: string): Promise<string | null> {
  const { toolbarGuid, menuGuid, unfiledGuid } = PlacesUtils.bookmarks;
  for (const parent of [toolbarGuid, menuGuid, unfiledGuid]) {
    const tree = (await PlacesUtils.promiseBookmarksTree(parent)) as {
      children?: { guid: string; title?: string }[];
    };
    const hit = tree.children?.find((c) => c.title === title);
    if (hit) return hit.guid;
  }
  return null;
}

add_task(async function a_bookmarks_write_back_that_would_break_the_merged_config_writes_nothing() {
  await withConfig(async ({ config, at }) => {
    // An imported file holds `[bookmarks] job` as a plain key (skipped as unknown): a table of
    // that name in config.toml would be a table over a scalar, which the merge refuses.
    const other = "[bookmarks]\njob = 1\n";
    await IOUtils.writeUTF8(at("b.toml"), other);
    const text = 'import = ["b.toml"]\n\n[bookmarks.work]\n"a" = "https://example.com/a"\n';
    await IOUtils.writeUTF8(config, text);
    await ConfigHost.reload();
    Assert.deepEqual(ConfigHost.errors, [], "sanity: the files load together");
    const mirror = ConfigHost.bookmarksFile;
    try {
      await waitUntil(async () => (await topFolder("work")) !== null, "the table is mirrored");
      await mirror.settledRuns();
      // Renamed in the Library: write_back "all" would rename the table to [bookmarks.job].
      await PlacesUtils.bookmarks.update({ guid: (await topFolder("work"))!, title: "job" });
      await waitUntil(
        () => shownNoticeText().includes("config.toml would not load with the change"),
        "the write-back is refused and said",
      );
      Assert.ok(
        shownNoticeText().startsWith("config.toml: Firefox's change could not be written"),
        `the notice names the file it could not write: ${shownNoticeText()}`,
      );
      await mirror.settledRuns();
      Assert.equal(await read(config), text, "config.toml is not written");
      Assert.equal(await read(at("b.toml")), other, "nor the imported file");
      Assert.deepEqual(ConfigHost.errors, [], "and the files still load");
    } finally {
      await mirror.forget();
      for (const title of ["work", "job"]) {
        const guid = await topFolder(title);
        if (guid) await PlacesUtils.bookmarks.remove(guid);
      }
    }
  });
});

add_task(async function about_vimma_lists_the_files_in_order() {
  await withConfig(async ({ config, at }) => {
    await IOUtils.writeUTF8(at("common.toml"), "[scroll]\nstep = 4\n");
    await IOUtils.writeUTF8(
      at("keys.toml"),
      'import = ["common.toml"]\n[keys]\nnew_tab = "prefix+m"\n',
    );
    await IOUtils.writeUTF8(config, 'import = ["keys.toml", "?local.toml"]\n');
    await ConfigHost.poll();
    Assert.deepEqual(ConfigHost.errors, [], "sanity: the files load");
    let data = await AboutVimma.collect(window);
    Assert.deepEqual(
      data.config.files,
      [
        { path: at("common.toml"), state: "read" },
        { path: at("keys.toml"), state: "read" },
        { path: at("local.toml"), state: "optional, absent" },
        { path: config, state: "read" },
      ],
      "every file in merge order, config.toml last, each with its state",
    );
    const report = AboutVimma.report(data);
    Assert.stringContains(
      report,
      "  files: common.toml (read), keys.toml (read), local.toml (optional, absent), " +
        "config.toml (read)\n",
      "the report names the files, never their folders",
    );

    // A file that cannot be read, and one that is not TOML: each shows why.
    await IOUtils.writeUTF8(at("keys.toml"), "[keys\n");
    await IOUtils.writeUTF8(at("local.toml"), "[scroll]\nstep = 6\n");
    await IOUtils.setPermissions(at("local.toml"), 0o000);
    try {
      await ConfigHost.poll();
      await waitUntil(() => ConfigHost.errors.length > 0, "the files are refused");
      data = await AboutVimma.collect(window);
      Assert.deepEqual(
        data.config.files.map((f: { path: string }) => f.path),
        [at("keys.toml"), at("local.toml"), config],
        "a file that is not TOML follows no import line",
      );
      Assert.stringMatches(data.config.files[0]!.state, /^line 1/, "its parse error");
      Assert.equal(
        data.config.files[1]!.state,
        "cannot be read (no permission); not read",
        "why the optional file was not read",
      );
      Assert.equal(data.config.files[2]!.state, "read");
      const named = AboutVimma.report(data);
      Assert.stringContains(named, "keys.toml:1:", "the report names the file of an error");
      // config.toml's own path stays, as before (redacted under home): only imports lose theirs.
      Assert.ok(!named.includes(at("keys.toml")), "never its path");

      // The page itself lists them in the Config section.
      const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:vimma");
      try {
        const items = await SpecialPowers.spawn(tab.linkedBrowser, [], async () => {
          const ready = () => content.document.querySelectorAll("#config-files li").length;
          await ContentTaskUtils.waitForCondition(() => ready() === 3, "the list is drawn");
          return [...content.document.querySelectorAll("#config-files li")].map(
            (li) => li.textContent,
          );
        });
        Assert.equal(items.length, 3);
        Assert.ok(items[1]!.startsWith(at("local.toml")), `path first: ${items[1]}`);
        Assert.ok(items[1]!.includes("no permission"), "then its state");
      } finally {
        BrowserTestUtils.removeTab(tab);
      }
    } finally {
      await IOUtils.setPermissions(at("local.toml"), 0o600);
    }

    // Without an import line there is one file: no list.
    await IOUtils.writeUTF8(config, "[scroll]\nstep = 5\n");
    await ConfigHost.poll();
    Assert.deepEqual((await AboutVimma.collect(window)).config.files, [], "no list");
  });
});

add_task(async function search_errors_from_an_imported_file_name_it_and_its_line() {
  await withConfig(async ({ config, at }) => {
    await IOUtils.writeUTF8(at("search.toml"), '# engines\n[search]\ndefault = "No Such Engine"\n');
    await IOUtils.writeUTF8(config, 'import = ["search.toml"]\n\n[scroll]\nstep = 5\n');
    await ConfigHost.poll();
    await waitUntil(
      () => segText("error")?.startsWith("search.toml:3: search.default: no search engine named"),
      "the status bar names the imported file and its line",
    );
    const data = await AboutVimma.collect(window);
    Assert.ok(
      data.search.errors[0]?.startsWith(`${at("search.toml")}:3: search.default:`),
      `about:vimma names its path: ${data.search.errors[0]}`,
    );
    await IOUtils.writeUTF8(at("search.toml"), "[search]\n");
    await ConfigHost.poll();
    await waitUntil(() => segText("error") === null, "fixed: the error is gone");
  });
});

add_task(async function source_reads_its_file_as_config_toml_is_read() {
  await withConfig(async ({ config, at }) => {
    await IOUtils.writeUTF8(config, "[scroll]\nstep = 5\n");
    await ConfigHost.poll();
    // Never opened: a FIFO would block the read, and every later one, for good.
    await mkfifo(at("fifo.toml"));
    await ConfigHost.reload(at("fifo.toml"));
    await waitUntil(
      () => segText("error") === "fifo.toml: not a regular file; not read",
      "a FIFO is refused",
    );
    await IOUtils.write(at("latin1.toml"), new Uint8Array([0x23, 0x20, 0xe4, 0x0a]));
    await ConfigHost.reload(at("latin1.toml"));
    await waitUntil(
      () => segText("error") === "latin1.toml: not UTF-8 text; not read",
      "text that is not UTF-8 is refused, never read with replacement characters",
    );
    await IOUtils.writeUTF8(at("big.toml"), `#${"x".repeat(1024 * 1024)}\n`);
    await ConfigHost.reload(at("big.toml"));
    await waitUntil(
      () => segText("error") === "big.toml: larger than 1 MiB; not read",
      "a file over the cap is refused",
    );
    await ConfigHost.reload(at("gone.toml"));
    await waitUntil(() => segText("error") === "gone.toml: no such file", "a missing file");
    Assert.equal(step(), 5, "config.toml stays in force throughout");
  });
});
