/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/local-text-files.md (#2744). A file: load whose extension is on
// `[files] text_extensions` opens as a text/plain document; the web, folders, chrome: addresses
// and files whose first bytes hold a NUL byte keep Firefox's own handling. Each "as before" case
// is compared with the same load under an empty list, so the test does not depend on what the
// desktop's MIME database says about an extension. Linux only (browser.toml): the list is a
// mime.types file, which macOS's type lookup does not read (decision 8, Since changed).

/* global FileUtils -- the browser window's */

"use strict";

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { TextFiles } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/TextFiles.sys.mjs",
);
const { HttpServer } = ChromeUtils.importESModule("resource://testing-common/httpd.sys.mjs");
const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");

const WEB = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);

const dir = PathUtils.join(PathUtils.tempDir, `vimma-local-text-${Date.now()}`);
const configFile = PathUtils.join(dir, "config.toml");
const files = PathUtils.join(dir, "files");
const saveDir = PathUtils.join(dir, "saved");
let writes = 0;

const TOML = '[ui]\ntabline = "auto"\n# vimma-local-text-toml\n';
const YAML = "services:\n  web:\n    image: vimma-local-text-yaml\n";
const MTS = "export const vimmaLocalText: string = 'mts';\n";

/** Writes config.toml and reads it at once (`:source`). */
async function useConfig(text: string) {
  writes++;
  await IOUtils.writeUTF8(configFile, `${text}\n${"#".repeat(writes)}\n`);
  await ConfigHost.reload();
  Assert.deepEqual(ConfigHost.errors, [], "config.toml applies");
  await TextFiles.settled;
}

/** The file: URL of a file in the fixture folder. */
function fileUrl(name: string): string {
  return PathUtils.toFileURI(PathUtils.join(files, name));
}

interface Outcome {
  /** "download" when Firefox offered the load for saving, else the document's type */
  type: string;
  /** the document's address, "" for a download */
  url: string;
  /** the start of the document's text, "" for a download */
  text: string;
}

/** Removes every download, so the next load's is the only one. */
async function clearDownloads() {
  const list = await Downloads.getList(Downloads.ALL);
  for (const d of await list.getAll()) {
    await list.remove(d);
    await d.finalize(true);
  }
  await IOUtils.remove(saveDir, { recursive: true, ignoreAbsent: true });
  await IOUtils.makeDirectory(saveDir);
}

const DOWNLOAD: Outcome = { type: "download", url: "", text: "" };
const ASK_DIALOG = "chrome://mozapps/content/downloads/unknownContentType.xhtml";

/**
 * Resolves with "download" when Firefox saves `url` or asks what to do with it (a type the
 * desktop has an application for asks; the dialog is closed, which cancels it).
 */
async function watchDownload(url: string) {
  await clearDownloads();
  const list = await Downloads.getList(Downloads.ALL);
  let view: { onDownloadAdded: (d: { source: { url: string } }) => void } | undefined;
  let watcher: ((subject: unknown, topic: string) => void) | undefined;
  const downloaded = new Promise<Outcome>((resolve) => {
    view = {
      onDownloadAdded: (d) => {
        if (d.source.url === url) resolve(DOWNLOAD);
      },
    };
    watcher = (subject, topic) => {
      if (topic !== "domwindowopened") return;
      const win = subject as Window;
      win.addEventListener(
        "load",
        () => {
          if (win.location.href !== ASK_DIALOG) return;
          win.close();
          resolve(DOWNLOAD);
        },
        { once: true },
      );
    };
  });
  await list.addView(view!);
  Services.ww.registerNotification(watcher!);
  return {
    downloaded,
    async stop() {
      await list.removeView(view!);
      Services.ww.unregisterNotification(watcher!);
      await clearDownloads();
    },
  };
}

/** Loads `url` in a new tab: what the tab shows, or "download" (watchDownload). */
async function outcome(url: string): Promise<Outcome> {
  const watch = await watchDownload(url);
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  const browser = tab.linkedBrowser;
  try {
    const shown = BrowserTestUtils.browserLoaded(browser, false, url).then(() =>
      SpecialPowers.spawn(browser, [], () => ({
        type: content.document.contentType,
        url: content.document.URL,
        text: (content.document.body?.textContent ?? "").slice(0, 200),
      })),
    );
    BrowserTestUtils.startLoadingURIString(browser, url);
    const got = await Promise.race([shown, watch.downloaded]);
    info(`${url}: ${got.type}`);
    return got;
  } finally {
    BrowserTestUtils.removeTab(tab);
    await watch.stop();
  }
}

/** The same load under an empty list and under the default list. */
async function withAndWithout(url: string): Promise<{ off: Outcome; on: Outcome }> {
  await useConfig("[files]\ntext_extensions = []");
  const off = await outcome(url);
  await useConfig("");
  const on = await outcome(url);
  return { off, on };
}

add_task(async function setup() {
  await IOUtils.makeDirectory(files, { createAncestors: true });
  await IOUtils.makeDirectory(saveDir);
  await IOUtils.writeUTF8(PathUtils.join(files, "config.toml"), TOML);
  await IOUtils.writeUTF8(PathUtils.join(files, "Cargo.TOML"), TOML);
  await IOUtils.writeUTF8(PathUtils.join(files, "compose.yaml"), YAML);
  await IOUtils.writeUTF8(PathUtils.join(files, "module.mts"), MTS);
  await IOUtils.writeUTF8(PathUtils.join(files, "notes.txt"), "plain notes\n");
  await IOUtils.writeUTF8(PathUtils.join(files, "page.html"), "<!doctype html><p>page</p>\n");
  await IOUtils.writeUTF8(PathUtils.join(files, "data.json"), '{"vimma": 1}\n');
  await IOUtils.writeUTF8(PathUtils.join(files, "notes.rtf"), "notes in plain text\n");
  // A listed extension on bytes that are not text: a video named .ts, a binary lock file.
  await IOUtils.write(
    PathUtils.join(files, "binary.toml"),
    new Uint8Array([0x47, 0x40, 0x00, 0x10, 0x00, 0x00, 0xb0, 0x0d, 0x61, 0x62, 0x63]),
  );
  await IOUtils.write(
    PathUtils.join(files, "archive.zip"),
    new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]),
  );
  // A folder whose name ends in a listed extension is still a folder listing.
  await IOUtils.makeDirectory(PathUtils.join(files, "folder.toml"));
  await IOUtils.writeUTF8(PathUtils.join(files, "folder.toml", "inside.txt"), "inside\n");
  await IOUtils.writeUTF8(
    PathUtils.join(files, "frame.html"),
    '<!doctype html><iframe id="f" src="config.toml"></iframe>\n',
  );
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", configFile],
      ["browser.download.dir", saveDir],
      ["browser.download.folderList", 2],
      ["browser.download.always_ask_before_handling_new_types", false],
    ],
  });
  await useConfig("");
  registerCleanupFunction(async () => {
    await clearDownloads();
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
  });
});

add_task(async function a_toml_file_opens_as_a_text_plain_document_at_its_file_address() {
  await useConfig("");
  const url = fileUrl("config.toml");
  const got = await outcome(url);
  Assert.equal(got.type, "text/plain", "config.toml is a text/plain document");
  Assert.equal(got.url, url, "the address stays the file: address");
  Assert.ok(got.text.includes("vimma-local-text-toml"), "the page shows the file's text");
});

add_task(async function a_yaml_file_opens_as_text() {
  await useConfig("");
  const got = await outcome(fileUrl("compose.yaml"));
  Assert.equal(got.type, "text/plain", "compose.yaml is a text/plain document");
  Assert.ok(got.text.includes("vimma-local-text-yaml"), "the page shows the file's text");
});

add_task(async function a_mts_file_opens_as_text_not_as_media() {
  await useConfig("");
  const got = await outcome(fileUrl("module.mts"));
  Assert.equal(got.type, "text/plain", "module.mts is a text/plain document");
  Assert.ok(got.text.includes("vimmaLocalText"), "the page shows the module's text");
});

add_task(async function an_upper_case_extension_matches() {
  await useConfig("");
  const got = await outcome(fileUrl("Cargo.TOML"));
  Assert.equal(got.type, "text/plain", "Cargo.TOML is a text/plain document");
});

add_task(async function a_txt_html_and_json_file_open_as_they_do_without_the_list() {
  for (const name of ["notes.txt", "page.html", "data.json"]) {
    const { off, on } = await withAndWithout(fileUrl(name));
    Assert.deepEqual(on, off, `${name} opens as it does without the list (${off.type})`);
  }
});

add_task(async function an_extension_that_is_not_listed_is_still_offered_for_saving() {
  await useConfig("");
  const got = await outcome(fileUrl("archive.zip"));
  Assert.equal(got.type, "download", "archive.zip is offered for saving");
});

add_task(async function a_listed_file_whose_first_bytes_hold_a_nul_byte_is_offered_for_saving() {
  const { off, on } = await withAndWithout(fileUrl("binary.toml"));
  Assert.notEqual(on.type, "text/plain", "binary.toml is not shown as text");
  Assert.deepEqual(on, off, "binary.toml opens as it does without the list");
});

add_task(async function a_folder_named_with_a_listed_extension_is_still_a_folder_listing() {
  const { off, on } = await withAndWithout(fileUrl("folder.toml"));
  Assert.notEqual(on.type, "text/plain", "folder.toml is not retyped");
  Assert.deepEqual(on, off, "folder.toml lists its files as it does without the list");
});

add_task(async function an_https_page_ending_in_toml_with_type_application_toml_still_downloads() {
  // The ^headers^ file serves it as application/toml.
  const { off, on } = await withAndWithout(WEB + "file_vimma_local_text.toml");
  Assert.equal(on.type, "download", "an https .toml typed application/toml is offered for saving");
  Assert.deepEqual(on, off, "and it does so without the list too");
});

add_task(async function an_http_page_with_no_content_type_ending_in_toml_is_typed_as_before() {
  // A path that really ends in .toml, with no Content-Type: httpd's path handlers set none.
  const server: nsIHttpServer = new HttpServer();
  server.registerPathHandler("/config.toml", (_req, res) => res.write(TOML));
  server.start(-1);
  try {
    const url = `http://localhost:${server.identity.primaryPort}/config.toml`;
    const { off, on } = await withAndWithout(url);
    Assert.deepEqual(on, off, `typed as without the list (${off.type})`);
    // Firefox types such a load by its extension only with network.sniff.use_extension.
    await SpecialPowers.pushPrefEnv({ set: [["network.sniff.use_extension", true]] });
    const both = await withAndWithout(url);
    await SpecialPowers.popPrefEnv();
    info(`with network.sniff.use_extension: ${both.off.type} / ${both.on.type}`);
  } finally {
    await new Promise((resolve) => server.stop(() => resolve(undefined)));
  }
});

add_task(async function an_https_toml_whose_first_bytes_hold_a_nul_byte_is_shown_as_before() {
  // The sniffer answers file: loads only: this HTML page, served as text/html (^headers^),
  // would become a download if it answered for https too.
  const { off, on } = await withAndWithout(WEB + "file_vimma_local_text_nul.toml");
  Assert.equal(off.type, "text/html", "Firefox shows the page");
  Assert.deepEqual(on, off, "and with the list it is the same page");
});

add_task(async function text_plain_keeps_txt_as_its_first_extension() {
  await useConfig('[files]\ntext_extensions = ["desktop", "toml"]');
  const mime = Cc["@mozilla.org/mime;1"].getService(Ci.nsIMIMEService);
  Assert.equal(mime.getPrimaryExtension("text/plain", ""), "txt", "a saved text file is .txt");
  await useConfig("");
});

add_task(async function a_chrome_address_that_reaches_a_listed_file_is_text_too() {
  const { off, on } = await withAndWithout(
    getRootDirectory(gTestPath) + "file_vimma_local_text.toml",
  );
  Assert.notEqual(off.type, "text/plain", `without the list, a chrome: .toml is ${off.type}`);
  Assert.equal(on.type, "text/plain", "with the list, it is text");
});

add_task(async function view_source_of_a_listed_file_opens_as_before() {
  const { off, on } = await withAndWithout("view-source:" + fileUrl("config.toml"));
  Assert.deepEqual(on, off, `view-source: shows it as without the list (${off.type})`);
});

// Decision 8, Since changed: the mime.types file types the extension wherever Firefox looks it
// up, so a frame and a file input see text/plain too (decision 4 and behaviour 5 do not hold on
// this route). Neither runs script or loads anything.
add_task(async function a_listed_file_in_a_frame_of_a_local_page_is_text_too() {
  const inner = fileUrl("config.toml");
  /** The frame's document type once it holds the file, or "download". */
  const frameType = async () => {
    const watch = await watchDownload(inner);
    let done = false;
    const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, fileUrl("frame.html"));
    try {
      const frame = tab.linkedBrowser.browsingContext!.children[0]!;
      const read = () =>
        SpecialPowers.spawn(frame, [], () => ({
          url: content.document.URL,
          type: content.document.contentType,
        }));
      const shown = TestUtils.waitForCondition(
        async () => done || (await read()).url === inner,
        "the frame holds the file",
      ).then(async () => (await read()).type);
      const got = await Promise.race([shown, watch.downloaded.then((o) => o.type)]);
      info(`the frame: ${got}`);
      return got;
    } finally {
      done = true;
      BrowserTestUtils.removeTab(tab);
      await watch.stop();
    }
  };
  await useConfig("[files]\ntext_extensions = []");
  const off = await frameType();
  await useConfig("");
  const on = await frameType();
  Assert.notEqual(off, "text/plain", `without the list, the frame's .toml is ${off}`);
  Assert.equal(on, "text/plain", "with the list, the frame shows it as text");
});

add_task(async function a_toml_file_picked_in_a_file_input_reports_text_plain() {
  const MockFilePicker = SpecialPowers.MockFilePicker;
  MockFilePicker.init(window.browsingContext);
  registerCleanupFunction(() => MockFilePicker.cleanup());
  const picked = async () => {
    MockFilePicker.setFiles([new FileUtils.File(PathUtils.join(files, "config.toml"))]);
    MockFilePicker.returnValue = MockFilePicker.returnOK;
    return BrowserTestUtils.withNewTab(WEB + "file_vimma_local_text_upload.html", async (b) => {
      const changed = SpecialPowers.spawn(b, [], () =>
        ContentTaskUtils.waitForEvent(content.document.getElementById("f")!, "change").then(
          () => true,
        ),
      );
      await BrowserTestUtils.synthesizeMouseAtCenter("#f", {}, b);
      await changed;
      return SpecialPowers.spawn(b, [], () => {
        const input = content.document.getElementById("f") as HTMLInputElement;
        return input.files?.[0]?.type ?? null;
      });
    });
  };
  await useConfig("[files]\ntext_extensions = []");
  const off = await picked();
  await useConfig("");
  const on = await picked();
  Assert.notEqual(off, "text/plain", `without the list, the page is told ${off}`);
  Assert.equal(on, "text/plain", "with the list, the page is told text/plain");
});

add_task(async function an_empty_list_turns_it_off_and_a_reloaded_list_applies_to_the_next_load() {
  // Firefox itself types .rtf as application/rtf on every platform, so the contrast does not
  // depend on the desktop's MIME database.
  const url = fileUrl("notes.rtf");
  await useConfig('[files]\ntext_extensions = ["rtf"]');
  Assert.equal((await outcome(url)).type, "text/plain", "a listed .rtf opens as text");
  await useConfig("[files]\ntext_extensions = []");
  Assert.equal((await outcome(url)).type, "download", "an empty list turns it off");
  await useConfig('[files]\ntext_extensions = ["yaml"]');
  Assert.equal((await outcome(url)).type, "download", "a list without rtf leaves it out");
  Assert.equal(
    (await outcome(fileUrl("compose.yaml"))).type,
    "text/plain",
    "and the listed yaml opens as text",
  );
  await useConfig('[files]\ntext_extensions = ["RTF"]');
  Assert.equal((await outcome(url)).type, "text/plain", "the reloaded list applies at once");
});

add_task(async function the_types_file_is_the_profiles_own_and_its_pref_is_not_saved() {
  const PREF = "helpers.private_mime_types_file";
  const path = PathUtils.join(PathUtils.profileDir, "vimma-text-files.mime.types");
  await useConfig('[files]\ntext_extensions = ["toml", "c++"]');
  Assert.equal(Services.prefs.getStringPref(PREF), path, "the pref names the profile's file");
  Assert.ok(!Services.prefs.prefHasUserValue(PREF), "on the default branch: prefs.js keeps none");
  Assert.equal((await IOUtils.stat(path)).permissions, 0o600, "only the user reads the file");
  const text = await IOUtils.readUTF8(path);
  Assert.ok(text.split("\n").includes("text/plain txt toml c++"), "one line types the list");
  await useConfig("[files]\ntext_extensions = []");
  Assert.notEqual(Services.prefs.getStringPref(PREF), path, "an empty list gives the pref back");
  Assert.ok(!(await IOUtils.exists(path)), "and removes the file");
  await useConfig("");
});
