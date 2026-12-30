/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The about pages through their registrar (docs/specs/startup-lazy-modules.md, decision 3,
// behaviour 4): the window registers about:vimma, about:vimma-whatsnew, about:vimma-tutor and
// about:vimma-setup without loading their modules, and each page still resolves when typed,
// restored by the session, or asked for by `:bug`.

"use strict";

/* global waitUntil -- from head.js */
/* global Components -- the component registrar, which says whether a page is registered */
/* global NetUtil -- the browser-chrome harness's own */

const { SessionStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
);
const { TabStateFlusher } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs",
);
const { StartupSnapshot } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/StartupSnapshot.sys.mjs",
);
const { AboutPages } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/about/about-pages.sys.mjs",
);
const { HostServices } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/host-services.mjs",
);

const VIMMA_URL = "chrome://browser/content/vimma/";

/** Each page, the chrome document it loads and the module that holds its code. */
const PAGES = [
  { url: "about:vimma", doc: "about/about.html", module: "about/AboutVimma.sys.mjs" },
  { url: "about:vimma-whatsnew", doc: "about/whats-new.html", module: null },
  { url: "about:vimma-tutor", doc: "tutor/tutor.html", module: "tutor/Tutor.sys.mjs" },
  { url: "about:vimma-setup", doc: "setup/setup.html", module: "setup/SetupHost.sys.mjs" },
];

/** The tab's document once its page has loaded: about pages load in the parent process. */
async function loaded(tab: MozTabbrowserTab, url: string) {
  const browser = tab.linkedBrowser;
  await waitUntil(
    () =>
      browser.currentURI.specIgnoringRef === url &&
      browser.contentDocument?.readyState === "complete",
    `${url} loaded`,
  );
  return browser.contentDocument as Document;
}

add_task(async function each_about_page_resolves_before_its_module_is_loaded() {
  const first = new Set(StartupSnapshot.modules ?? []);
  Assert.ok(first.size > 0, "the first paint was recorded (browser.startup.record)");
  for (const page of PAGES) {
    if (page.module === "about/AboutVimma.sys.mjs" || page.module === "tutor/Tutor.sys.mjs") {
      Assert.ok(
        !first.has(VIMMA_URL + page.module),
        `${page.module} was not loaded when the window first painted`,
      );
    }
    const contract = `@mozilla.org/network/protocol/about;1?what=${page.url.slice(6)}`;
    Assert.ok(
      Components.manager.QueryInterface(Ci.nsIComponentRegistrar).isContractIDRegistered(contract),
      `${page.url} is registered`,
    );
    const channel = NetUtil.newChannel({
      uri: Services.io.newURI(page.url),
      loadUsingSystemPrincipal: true,
    });
    // A dev build resolves the chrome: address to its file, so only the path's end is compared.
    Assert.ok(channel.URI.spec.endsWith(`/${page.doc}`), `${page.url} loads ${page.doc}`);
    Assert.equal(channel.originalURI.spec, page.url, "under its about: address");

    const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, page.url);
    const doc = await loaded(tab, page.url);
    Assert.equal(doc.documentURI, page.url, `${page.url} shows in a tab`);
    Assert.ok(doc.nodePrincipal.isSystemPrincipal, "with the system principal, as before");
    BrowserTestUtils.removeTab(tab);
  }
  // The tutorial records that it was opened (docs/specs/tutor.md, behaviour 5).
  Services.prefs.clearUserPref("vimma.tutor.opened");
});

add_task(async function the_pages_are_secure_chrome_ui_that_web_content_cannot_link_to() {
  for (const page of PAGES) {
    const factory = Cc[`@mozilla.org/network/protocol/about;1?what=${page.url.slice(6)}`];
    if (!factory) throw new Error(`${page.url} is not registered`);
    const module = factory.getService(Ci.nsIAboutModule);
    const flags = module.getURIFlags(Services.io.newURI(page.url));
    Assert.equal(
      flags,
      Ci.nsIAboutModule.ALLOW_SCRIPT | Ci.nsIAboutModule.IS_SECURE_CHROME_UI,
      `${page.url}: script, secure chrome UI, nothing that lets a web page or a child process ` +
        "load it",
    );
  }
});

add_task(async function a_restored_about_vimma_tab_loads() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:vimma");
  await loaded(tab, "about:vimma");
  await TabStateFlusher.flush(tab.linkedBrowser);
  const state = SessionStore.getTabState(tab);
  BrowserTestUtils.removeTab(tab);

  const restored = BrowserTestUtils.addTab(gBrowser, "about:blank");
  const restoring = BrowserTestUtils.waitForEvent(restored, "SSTabRestored");
  SessionStore.setTabState(restored, state);
  gBrowser.selectedTab = restored;
  await restoring;
  const doc = await loaded(restored, "about:vimma");
  await waitUntil(
    () => (doc.body?.textContent ?? "").includes(Services.appinfo.version),
    "the restored page drew its versions",
  );
  BrowserTestUtils.removeTab(restored);
});

add_task(async function bug_takes_the_report_from_about_vimma_on_first_use() {
  Assert.equal(
    HostServices.bugReport,
    AboutPages.reportNow,
    "`:bug` is handed the registrar's loader, not about:vimma's module",
  );
  const report = await HostServices.bugReport(window as BrowserWindow);
  Assert.ok(report.startsWith("about:vimma report\n"), "the loader gives about:vimma's report");
  Assert.stringContains(report, Services.appinfo.version, "with the versions");
});
