/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// about:vimma-whatsnew (docs/specs/whats-new.md, decision 9): the release notes the build carries,
// registered at runtime as about:vimma is (AboutVimma.sys.mjs), so it needs no upstream patch. It
// exists only while vimma.feature.whatsNew is on, so a pref flipped in about:config applies
// without a restart. The page is chrome://browser/content/vimma/about/whats-new.html in the parent
// process (no URI_*_IN_CHILD flag) with the system principal its chrome: channel carries; neither
// a web page nor an agent can open it (no URI_SAFE_FOR_UNTRUSTED_CONTENT, no MAKE_LINKABLE; an
// agent loads only http and https).

import { FEATURE_PREF } from "../core/whats-new.mjs";

const PAGE_URL = "chrome://browser/content/vimma/about/whats-new.html";
const CONTRACT = "@mozilla.org/network/protocol/about;1?what=vimma-whatsnew";

/** An nsIAboutModule that is its own nsIFactory, as about:vimma's. */
const aboutModule = {
  QueryInterface: ChromeUtils.generateQI(["nsIAboutModule", "nsIFactory"]),
  getURIFlags(): number {
    return Ci.nsIAboutModule.ALLOW_SCRIPT | Ci.nsIAboutModule.IS_SECURE_CHROME_UI;
  },
  getChromeURI(): nsIURI {
    return Services.io.newURI(PAGE_URL);
  },
  newChannel(uri: nsIURI, loadInfo: nsILoadInfo): nsIChannel {
    const channel = Services.io.newChannelFromURIWithLoadInfo(
      Services.io.newURI(PAGE_URL),
      loadInfo,
    );
    channel.originalURI = uri;
    return channel;
  },
  createInstance(iid: nsIJSIID<unknown>): unknown {
    return aboutModule.QueryInterface(iid);
  },
};

const registrar = (): nsIComponentRegistrar =>
  Components.manager.QueryInterface(Ci.nsIComponentRegistrar);

let classID: nsID | null = null;
let started = false;

/** Registers the page while the pref is on and unregisters it while it is off. */
function sync(): void {
  const on = Services.prefs.getBoolPref(FEATURE_PREF, false);
  if (on && !classID) {
    classID = Components.ID(Services.uuid.generateUUID().toString());
    registrar().registerFactory(classID, "about:vimma-whatsnew", CONTRACT, aboutModule);
  } else if (!on && classID) {
    registrar().unregisterFactory(classID, aboutModule);
    classID = null;
  }
}

export const AboutWhatsNew = {
  /** Once per process (vimma.js). */
  init(): void {
    if (started) return;
    started = true;
    sync();
    Services.prefs.addObserver(FEATURE_PREF, sync);
  },
};
