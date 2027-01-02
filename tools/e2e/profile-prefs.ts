/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The throwaway profile's prefs, apart from the launcher, so that release.yml's build job, which
// runs tools/release/jarlog-run.ts with them, loads no other e2e or core module. No imports.

export type Pref = readonly [string, boolean | number | string];

/**
 * Prefs for the throwaway profile. The control socket on; everything that would pop up a first
 * run page, a dialog or reach the network off. Mostly the engine's
 * remote/shared/RecommendedPreferences.sys.mjs (what Marionette applies), plus telemetry and
 * stable-pixel settings for screenshots.
 */
export const PROFILE_PREFS: ReadonlyArray<Pref> = Object.freeze([
  ["vimma.control.enabled", true],
  // The browser runs outside a test harness here, so the first-run setup would open a tab of
  // its own in every scenario (docs/specs/first-run-setup.md decision 1).
  ["vimma.setup.offered", true],
  // Nor the release notes page after an update (docs/specs/whats-new.md, Tests), which a profile
  // with a milestone and no seen version gets in a packaged build (the site suite's tarball, the
  // macOS e2e's app). A seen version newer than any build makes each start a downgrade, which
  // opens nothing whatever version runs; user.js sets it again at each start.
  ["vimma.whatsnew.seen", "1000.0.0"],
  // The start page offers `:tutor` until the tutorial was opened (docs/specs/tutor.md, behaviour
  // 5): every scenario would show the item; the tutor scenarios turn it back on.
  ["vimma.tutor.opened", true],
  // Screenshots in Vimma's built-in colours, whatever Omarchy theme the machine has (HOME is
  // already inside the profile; this keeps baselines stable if that ever changes).
  ["vimma.theme.source", "builtin"],
  // No first-run config.toml under the profile's HOME: its "created …" notice would sit in the
  // first screenshots. browser_vimma_config_first_run.ts covers the first run.
  ["vimma.config.firstRunDone", true],
  // first run, default browser, welcome and what's-new pages
  ["browser.shell.checkDefaultBrowser", false],
  ["browser.startup.homepage_override.mstone", "ignore"],
  ["browser.startup.page", 0],
  ["startup.homepage_welcome_url", "about:blank"],
  ["startup.homepage_welcome_url.additional", ""],
  ["browser.aboutwelcome.enabled", false],
  ["browser.preonboarding.enabled", false],
  ["termsofuse.bypassNotification", true],
  ["browser.startup.couldRestoreSession.count", -1],
  ["browser.sessionstore.resume_from_crash", false],
  ["toolkit.startup.max_resumed_crashes", -1],
  ["browser.tabs.warnOnClose", false],
  ["browser.warnOnQuit", false],
  // ctrl+q quits without a dialog: teardown quits that way, so quit observers remove the
  // discovery file (a signal skips them; spec m0-control-server)
  ["browser.warnOnQuitShortcut", false],
  ["browser.newtabpage.enabled", false],
  ["browser.uitour.enabled", false],
  // telemetry and data reporting
  ["datareporting.policy.dataSubmissionEnabled", false],
  ["datareporting.policy.dataSubmissionPolicyBypassNotification", true],
  ["datareporting.healthreport.uploadEnabled", false],
  ["datareporting.usage.uploadEnabled", false],
  ["toolkit.telemetry.enabled", false],
  ["toolkit.telemetry.unified", false],
  ["toolkit.telemetry.archive.enabled", false],
  ["toolkit.telemetry.server", "data:,"],
  ["telemetry.fog.test.localhost_port", -1],
  ["app.normandy.enabled", false],
  ["app.normandy.api_url", ""],
  ["app.shield.optoutstudies.enabled", false],
  // updates and background network
  ["app.update.disabledForTesting", true],
  ["extensions.update.enabled", false],
  ["extensions.getAddons.cache.enabled", false],
  ["extensions.systemAddon.update.enabled", false],
  ["browser.search.update", false],
  ["browser.region.network.url", ""],
  ["browser.safebrowsing.malware.enabled", false],
  ["browser.safebrowsing.phishing.enabled", false],
  ["browser.safebrowsing.downloads.enabled", false],
  ["browser.safebrowsing.blockedURIs.enabled", false],
  ["browser.safebrowsing.update.enabled", false],
  ["services.settings.server", "data:,#remote-settings-dummy/v1"],
  ["network.captive-portal-service.enabled", false],
  ["network.connectivity-service.enabled", false],
  ["browser.urlbar.suggest.searches", false],
  // The URL bar's placeholder names the default engine from the first paint, as in a used
  // profile, where Firefox has saved its name here. A new profile shows the engine-less one until
  // the search service has started, and then keeps it while the bar is empty (UrlbarInputBase's
  // #deferUpdatePlaceholder), so a screenshot showed either (issue #944). Google is the default
  // with the region unknown (browser.region.network.url is off).
  ["browser.urlbar.placeholderName", "Google"],
  // A private window reads its own copy (SearchUIUtils.updatePlaceholderNamePreference), with the
  // same race (issue #953).
  ["browser.urlbar.placeholderName.private", "Google"],
  ["browser.topsites.contile.enabled", false],
  ["browser.translations.enable", false],
  ["browser.ml.enable", false],
  ["dom.push.connection.enabled", false],
  ["geo.provider.network.url", ""],
  ["signon.rememberSignons", false],
  // stable pixels for screenshots
  ["ui.prefersReducedMotion", 1],
  ["gfx.webrender.software", true],
  ["browser.toolbars.bookmarks.visibility", "never"],
  ["focusmanager.testmode", true],
  // the same pixels on every machine: one device pixel per CSS pixel whatever the desktop's
  // scaling, and a light theme whatever the desktop's (a desktop's GDK_SCALE=2 once leaked in)
  ["layout.css.devPixelsPerPx", "1.0"],
  ["ui.systemUsesDarkTheme", 0],
  ["layout.css.prefers-color-scheme.content-override", 1],
]);

/** @returns user.js */
export function userJs(prefs: ReadonlyArray<readonly [string, boolean | number | string]>): string {
  return prefs
    .map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});\n`)
    .join("");
}
