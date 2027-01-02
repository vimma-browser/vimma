/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Vimma's about pages, registered at runtime once per process before the window's first paint
// (docs/specs/startup-lazy-modules.md, decision 3): about:vimma (m5-about-vimma), about:vimma-whatsnew
// (whats-new), about:vimma-tutor (tutor), about:vimma-setup (first-run-setup), and
// about:vimma-guide (agent-help) while its feature's pref is on. Firefox's own
// about pages are a C++ table (AboutRedirector.cpp); these are nsIAboutModule factories, the way
// BrowserTestUtils.registerAboutPage does it, so they need no upstream patch. Each page is a
// chrome:// document loaded under its about: address in the parent process (no URI_*_IN_CHILD
// flag), with the system principal its chrome: channel carries; web content cannot link to it (no
// URI_SAFE_FOR_UNTRUSTED_CONTENT, no MAKE_LINKABLE). A factory needs only the page's address, so
// this module imports nothing of Vimma at load: a page's own module loads with the page, and a
// session-restored about tab still resolves, since the factories exist before the first navigation.

type LazyName = "AboutVimma";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
  AboutVimma: "chrome://browser/content/vimma/about/AboutVimma.sys.mjs",
});

/** Each page's about: name and the chrome document it shows. */
const PAGES: readonly { what: string; page: string }[] = [
  { what: "vimma", page: "chrome://browser/content/vimma/about/about.html" },
  { what: "vimma-whatsnew", page: "chrome://browser/content/vimma/about/whats-new.html" },
  { what: "vimma-tutor", page: "chrome://browser/content/vimma/tutor/tutor.html" },
  { what: "vimma-setup", page: "chrome://browser/content/vimma/setup/setup.html" },
];

/** An nsIAboutModule that is its own nsIFactory, showing `page`. */
function aboutModule(page: string) {
  const module = {
    QueryInterface: ChromeUtils.generateQI(["nsIAboutModule", "nsIFactory"]),
    getURIFlags(): number {
      return Ci.nsIAboutModule.ALLOW_SCRIPT | Ci.nsIAboutModule.IS_SECURE_CHROME_UI;
    },
    getChromeURI(): nsIURI {
      return Services.io.newURI(page);
    },
    newChannel(uri: nsIURI, loadInfo: nsILoadInfo): nsIChannel {
      const channel = Services.io.newChannelFromURIWithLoadInfo(Services.io.newURI(page), loadInfo);
      channel.originalURI = uri;
      return channel;
    },
    createInstance(iid: nsIJSIID<unknown>): unknown {
      return module.QueryInterface(iid);
    },
  };
  return module;
}

/**
 * about:vimma-guide (docs/specs/agent-help.md, behaviour 7): registered only while
 * vimma.feature.agent_help is on (decision 19; core's AGENT_HELP_PREF, named here so that this
 * module imports nothing), and taken away when it is turned off, so a pref flipped in
 * about:config applies without a restart.
 */
const GUIDE = {
  what: "vimma-guide",
  pref: "vimma.feature.agent_help",
  module: aboutModule("chrome://browser/content/vimma/about/guide.html"),
};
let guideId: nsID | null = null;

function syncGuide(): void {
  const registrar = Components.manager.QueryInterface(Ci.nsIComponentRegistrar);
  const on = Services.prefs.getBoolPref(GUIDE.pref, false);
  if (on && !guideId) {
    guideId = Components.ID(Services.uuid.generateUUID().toString());
    registrar.registerFactory(
      guideId,
      `about:${GUIDE.what}`,
      `@mozilla.org/network/protocol/about;1?what=${GUIDE.what}`,
      GUIDE.module,
    );
  } else if (!on && guideId) {
    registrar.unregisterFactory(guideId, GUIDE.module);
    guideId = null;
  }
}

let registered = false;

export const AboutPages = {
  /** Once per process (vimma.js): the pages resolve from then on. */
  register(): void {
    if (registered) return;
    registered = true;
    const registrar = Components.manager.QueryInterface(Ci.nsIComponentRegistrar);
    for (const { what, page } of PAGES) {
      const contract = `@mozilla.org/network/protocol/about;1?what=${what}`;
      if (registrar.isContractIDRegistered(contract)) continue;
      registrar.registerFactory(
        Components.ID(Services.uuid.generateUUID().toString()),
        `about:${what}`,
        contract,
        aboutModule(page),
      );
    }
    syncGuide();
    Services.prefs.addObserver(GUIDE.pref, syncGuide);
  },

  /**
   * The report of `win` as it is now, for `:bug` (HostServices, so without `this`): about:vimma's
   * module loads on the first call. A failed load rejects, and `:bug` says it copied nothing.
   */
  async reportNow(win: BrowserWindow): Promise<string> {
    return lazy.AboutVimma.reportNow(win);
  },
};
