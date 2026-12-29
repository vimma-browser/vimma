/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-api-export.md, behaviours 1 to 6, Delivery 2. `:api export <name>`
// on the fixture shop: a recording of the shop's page, signed in, exports once stopped as an
// OpenAPI document in the download folder (mode 0600, listed as the user's own download, never
// replacing a file) that holds the shapes and none of the values the page sent or received; a
// kept service exports without the values its file keeps; each refusal writes nothing; no export
// is a row of `:mcp log`; and the exported file, named as `spec`, is a published service.

"use strict";

/* global waitUntil, runCommandLine, vimmaStateOf, shownPromptText -- from head.js */
/* global add_setup -- the harness */
/* global apisFolder -- from head_vimma_apis.js */
/* global installShop, signInShop, openShop, shopCall, shopAgentContainer, shopDescription,
   withShopRecording, showShopTab, untilShopStopped, seedShopSeen,
   addShopTask -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

const { ApiRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);
const { ApiHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { HostServices } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/host-services.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { descriptionText } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/recorded-description.mjs",
);
const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");

/** The download folder of this file's tasks, emptied before each. */
const saveDir = PathUtils.join(PathUtils.tempDir, "vimma-api-export-downloads");

/**
 * The shop's user and what the page sent or received, which no exported file may hold: the
 * session cookie (the user's name), its anti-forgery cookie, the one-use session tokens, a
 * search term, product names, a price, a store id and the media type the page asked for.
 */
const USER = "zq7user";
const VALUES = [
  USER,
  `${USER}-csrf`,
  "tok-0",
  "oatq",
  "Oat drink",
  "Rye bread",
  "1.89",
  "N106",
  "shop.search",
  "f5b03e8bc12d2909",
];

/** The names in the download folder, sorted. */
async function files() {
  return (await IOUtils.getChildren(saveDir)).map((p) => PathUtils.filename(p)).sort();
}

/** The window's notices so far, oldest first, as `:messages` keeps them. */
const noticeEntries = (): { text: string }[] => vimmaStateOf(window).notice.history;

/**
 * `:api <line>` typed in the window, and every notice it gave, one per line: an export says
 * what it wrote in a notice of its own, and no second notice of the download list's may
 * replace it. Waits for a notice that `done` accepts, the export's own for an export.
 */
async function api(line: string, done: (text: string) => boolean = () => true) {
  const before = new Set(noticeEntries());
  const given = () =>
    noticeEntries()
      .filter((e) => !before.has(e))
      .map((e) => e.text);
  await runCommandLine(`api ${line}`);
  await waitUntil(() => given().some(done), `:api ${line} says what it did`);
  return given().join("\n");
}

const anExport = (text: string) => text.startsWith("exported ");

/** The download list's entry for `name` in saveDir. */
async function listed(name: string) {
  const list = await Downloads.getList(Downloads.ALL);
  return (await list.getAll()).find((d) => d.target.path === PathUtils.join(saveDir, name));
}

/**
 * `link` made a symbolic link to `target` by python3, as a user's dotfiles tool makes one;
 * chrome code has no call that makes a link.
 */
async function symlink(target: string, link: string) {
  const proc = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
  const py = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  py.initWithPath("/usr/bin/python3");
  proc.init(py);
  const argv = ["-c", "import os,sys; os.symlink(sys.argv[1], sys.argv[2])", target, link];
  // nsIProcess notifies "process-failed" for a non-zero exit.
  const topic = await new Promise((resolve) =>
    proc.runAsync(argv, argv.length, { observe: (_s, t) => resolve(t) }),
  );
  Assert.equal(topic, "process-finished", `a link ${link}`);
}

/** A file's mode, as octal text. */
const modeOf = async (path: string) => ((await IOUtils.stat(path)).permissions & 0o777).toString(8);

add_setup(async () => {
  await IOUtils.remove(saveDir, { recursive: true, ignoreAbsent: true });
  await IOUtils.makeDirectory(saveDir);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.download.dir", saveDir],
      ["browser.download.folderList", 2],
    ],
  });
  registerCleanupFunction(async () => {
    const list = await Downloads.getList(Downloads.ALL);
    for (const d of await list.getAll()) {
      if (d.target.path.startsWith(saveDir)) await list.remove(d);
    }
    await IOUtils.remove(saveDir, { recursive: true, ignoreAbsent: true });
  });
});

/** Empties the download folder before a task. */
async function emptySaves() {
  for (const p of await IOUtils.getChildren(saveDir)) await IOUtils.remove(p);
}

addShopTask(async function a_recording_exports_its_shapes_and_none_of_its_values() {
  await emptySaves();
  await installShop();
  await signInShop(shopAgentContainer(), USER);
  await withShopRecording("", async () => {
    const shop = await openShop();
    await showShopTab(shop);
    await runCommandLine("api record shop");
    await waitUntil(() => shownPromptText().includes("Record example.com"), "the question shows");
    EventUtils.synthesizeKey("y", {});
    await waitUntil(() => ApiRecorder.running?.name === "shop", "y starts the recording");

    for (const [fn, args] of [
      ["product", [1]],
      ["product", [2, "en"]],
      ["search", ["oatq"]],
      ["searchMedia", ["oatq"]],
      ["searchPost", ["oat"]],
      ["searchGraphql", ["oatq", 3]],
      ["basket", []],
      ["addToBasket", [1, 2]],
      ["addToBasket", [2, 1]],
      ["addToBasket", [3, 1]],
      ["favourite", [1]],
      ["favourite", [2]],
      ["favourite", [3]],
    ] as [string, unknown[]][]) {
      const r = await shopCall(shop, fn, args);
      Assert.equal(r.status, 200, `the page's ${fn} is answered`);
    }

    // Behaviour 2: a list that still grows is no description to export.
    const logRows = AgentGate.log.length;
    Assert.equal(
      await api("export shop"),
      "api export: shop is still recording: stop it first with :api record stop",
      "the export waits for the stop",
    );
    Assert.deepEqual(await files(), [], "and writes nothing");

    await runCommandLine("api record stop");
    const seen = await untilShopStopped();
    const rest = seen.description.operations.filter(
      (o: { kind: string }) => o.kind === "rest",
    ).length;
    const graphql = seen.description.operations.length - rest;
    Assert.greater(graphql, 0, "the recording saw the GraphQL search");

    // Behaviours 1, 3 and 4: the seen list, `recorded, not kept`, exports.
    Assert.equal(
      await api("export shop", anExport),
      `exported shop: ${rest} operations to "shop.openapi.json" in ${saveDir} · ` +
        `${graphql} left out (GraphQL)`,
      "the notice counts the operations and names the file, its folder and what was left out",
    );
    const path = PathUtils.join(saveDir, "shop.openapi.json");
    Assert.equal(await modeOf(path), "600", "the file is the user's alone");
    const text = await IOUtils.readUTF8(path);
    info(`the file's head:\n${text.split("\n").slice(0, 12).join("\n")}`);
    const doc = JSON.parse(text);
    Assert.equal(doc.openapi, "3.1.0");
    Assert.equal(doc.info.title, "example.com (recorded)");
    Assert.deepEqual(doc.servers, [{ url: "https://example.com" }]);
    const add = doc.paths["/api/basket/items"]?.post;
    Assert.ok(add, "the basket's write is in the document");
    Assert.deepEqual(
      add.parameters.find((p: { name: string }) => p.name === "X-CSRF-Token"),
      {
        name: "X-CSRF-Token",
        in: "header",
        required: true,
        schema: { type: "string" },
        description: "The value of the cookie shop_csrf.",
        "x-vimma-derived": { cookie: "shop_csrf" },
      },
      "the anti-forgery header names its cookie, not its value",
    );
    for (const value of VALUES) {
      Assert.ok(!text.includes(value), `the file holds no ${JSON.stringify(value)}`);
    }

    // Behaviour 3: a second export never replaces the first.
    Assert.equal(
      await api("export shop", anExport),
      `exported shop: ${rest} operations to "shop.openapi (1).json" in ${saveDir} · ` +
        `${graphql} left out (GraphQL)`,
    );
    Assert.deepEqual(await files(), ["shop.openapi (1).json", "shop.openapi.json"]);
    Assert.equal(await IOUtils.readUTF8(path), text, "the first file is as it was");
    Assert.equal(
      await IOUtils.readUTF8(PathUtils.join(saveDir, "shop.openapi (1).json")),
      text,
      "the same list exports to the same bytes",
    );
    for (const name of await files()) {
      const download = await listed(name);
      Assert.ok(download?.succeeded, `${name} is listed as a finished download`);
      Assert.ok(!HostServices.isAgentDownload(download), `${name} is the user's, unmarked`);
    }

    // Behaviour 5: no agent learns of it.
    Assert.equal(AgentGate.log.length, logRows, "no export is a row of :mcp log");
  });
});

addShopTask(
  async function a_kept_service_exports_without_its_kept_values_and_refusals_write_nothing() {
    await emptySaves();
    await withShopRecording("", async ({ dir }) => {
      await ApiHost.forgetRecordedForTests();
      const folder = apisFolder(dir);
      await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
      await IOUtils.writeUTF8(
        PathUtils.join(folder, "shop.recorded.json"),
        descriptionText(shopDescription()),
      );
      await IOUtils.writeUTF8(
        PathUtils.join(folder, "shop.toml"),
        `source = "recorded"\nsite = "example.com"\npurpose = "weekly groceries zzpurpose"\n` +
          `only = ["get-api-search"]\n\n[defaults]\n"lang" = "zzkeptlang"\n`,
      );
      await ConfigHost.reload();
      Assert.equal(ApiHost.service("shop")?.source, "recorded", "the kept shop is in force");
      try {
        const said = await api("export shop", anExport);
        Assert.ok(said.startsWith("exported shop: "), `the kept shop exports: ${said}`);
        const text = await IOUtils.readUTF8(PathUtils.join(saveDir, "shop.openapi.json"));
        for (const value of ["zzkeptlang", "zzpurpose", "weekly groceries"]) {
          Assert.ok(!text.includes(value), `the file holds no ${value}`);
        }
        const doc = JSON.parse(text);
        Assert.ok(
          doc.paths["/api/basket/items"]?.post,
          "every operation is exported, not only those of `only`",
        );

        // Behaviour 6: the file, named as a published service's spec, is read as one.
        await IOUtils.writeUTF8(
          PathUtils.join(folder, "shop-api.toml"),
          `spec = ${JSON.stringify(PathUtils.join(saveDir, "shop.openapi.json"))}\n` +
            `base = "https://example.com"\n`,
        );
        await ConfigHost.reload();
        const got = await ApiHost.index("shop-api");
        Assert.ok(!("error" in got), `the exported file indexes: ${JSON.stringify(got)}`);
        const ids = (got as { index: { operations: { id: string }[] } }).index.operations
          .map((o) => o.id)
          .sort();
        const exported = Object.values(doc.paths)
          .flatMap((item) => Object.values(item as object))
          .map((o) => (o as { operationId: string }).operationId)
          .sort();
        Assert.deepEqual(ids, exported, "the published service holds the exported operations");

        // Behaviour 2: a published service, a name nobody has and an unreadable file refuse.
        const before = await files();
        Assert.equal(
          await api("export shop-api"),
          "api export: shop-api is not a recorded service: its description is the one its spec names",
        );
        Assert.equal(
          await api("export nobody"),
          "api export: no service nobody in apis/ (:api lists them)",
        );
        await IOUtils.writeUTF8(PathUtils.join(folder, "broken.toml"), "spec = 3\n");
        await ConfigHost.reload();
        Assert.equal(
          await api("export broken"),
          "api export: broken: its file in apis/ has errors (:api lists them)",
          "a service file with errors is refused",
        );
        // F11: a link in place of the description is not followed, also by an export.
        const real = PathUtils.join(dir, "elsewhere.recorded.json");
        await IOUtils.move(PathUtils.join(folder, "shop.recorded.json"), real);
        await symlink(real, PathUtils.join(folder, "shop.recorded.json"));
        await ApiHost.forgetRecordedForTests();
        Assert.equal(
          await api("export shop"),
          "api export: apis/shop.recorded.json is a link; Vimma reads only the file it wrote",
          "a linked description is refused",
        );
        await IOUtils.remove(PathUtils.join(folder, "shop.recorded.json"));
        await IOUtils.writeUTF8(PathUtils.join(folder, "shop.recorded.json"), "{ not json");
        await ApiHost.forgetRecordedForTests();
        Assert.equal(
          await api("export shop"),
          "api export: apis/shop.recorded.json: the description is not JSON",
        );
        Assert.deepEqual(await files(), before, "no refusal writes a file");
      } finally {
        await ApiHost.forgetRecordedForTests();
      }
    });
  },
);

addShopTask(async function a_list_of_graphql_alone_exports_nothing() {
  await emptySaves();
  await withShopRecording("", async () => {
    const graphqlOnly = shopDescription();
    graphqlOnly.operations = graphqlOnly.operations.filter((o) => o.kind === "graphql");
    seedShopSeen("gql", graphqlOnly);
    const n = graphqlOnly.operations.length;
    Assert.equal(
      await api("export gql"),
      `api export: nothing to export from gql: ${n === 1 ? "its 1 operation is" : `all ${n} operations are`} GraphQL`,
    );
    Assert.deepEqual(await files(), [], "nothing was written");
  });
});
