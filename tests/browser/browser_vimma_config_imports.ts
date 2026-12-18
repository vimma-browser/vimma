/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/config-imports.md, "Reading and reloading" and "Errors". config.toml's
// `import` line behind vimma.feature.configImports: every file is read and polled, an error in
// any of them keeps the whole config in force and is shown with its file, and `:source <file>`
// follows that file's imports.

"use strict";

/* global waitUntil, runCommandLine, waitForNotice -- from head.js */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { VimmaUpdates } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/updates/VimmaUpdates.sys.mjs",
);

const PAGE = "https://example.com/";
const FEATURE = "vimma.feature.configImports";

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
 * A throwaway folder whose config.toml is in force for `task`, the feature on (or as `feature`
 * says), with the timer's poll held off: the task polls by hand, so that one poll means one.
 */
async function withConfig(
  task: (paths: { dir: string; config: string; at: (name: string) => string }) => Promise<void>,
  { feature = true, config = "config.toml" } = {},
) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-config-imports");
  const at = (name: string) => PathUtils.join(dir, ...name.split("/"));
  const paths = { dir, config: at(config), at };
  await SpecialPowers.pushPrefEnv({
    set: [
      [FEATURE, feature],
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

add_task(async function with_the_feature_off_import_is_an_unknown_key() {
  await withConfig(
    async ({ config, at }) => {
      await IOUtils.writeUTF8(at("keys.toml"), '[keys]\nnew_tab = "prefix+m"\n');
      await IOUtils.writeUTF8(config, 'import = ["keys.toml"]\n\n[scroll]\nstep = 5\n');
      await ConfigHost.poll();
      Assert.equal(step(), 5, "config.toml applies");
      Assert.equal(newTab(), undefined, "the imported file is not read");
      Assert.deepEqual(
        ConfigHost.warnings.map((w: { message: string }) => w.message),
        ['unknown key "import"; skipped'],
        "import is skipped as today",
      );
      // A change to the file the line names is not polled either.
      await IOUtils.writeUTF8(at("keys.toml"), '[keys]\nnew_tab = "prefix+y"\n');
      await ConfigHost.poll();
      Assert.equal(newTab(), undefined, "still not read");
    },
    { feature: false },
  );
});
