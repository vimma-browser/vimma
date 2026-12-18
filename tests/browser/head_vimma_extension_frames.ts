/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The fixture add-on of the extension-frame mochitests (docs/specs/keyboard-logins.md,
// behaviours 9 and 10): it draws its own page as a frame inside a closed shadow root of
// https://example.com's fixture page (file_vimma_extension_frame.html), as Bitwarden, 1Password
// and Proton Pass draw their menus, so the page can neither see nor reach it. The menu has two
// buttons, a link and a text field; each reports its activation to the test as an
// `activated` message with its id. Loaded with Services.scriptloader.loadSubScript into the
// test's scope.

"use strict";

/* exported FRAME_ADDON_ID, FRAME_PAGE, installFrameAddon, frameAddonFrame, clickInFrame,
   focusInFrame */

const FRAME_ADDON_ID = "frames@vimma.test";
const FRAME_PAGE = `https://example.com${getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "",
)}file_vimma_extension_frame.html`;

/**
 * Installs and starts the fixture add-on; the caller unloads it. By default it draws its menu at
 * once, in the fixture page's top document; the options draw it elsewhere or otherwise.
 *
 * - matches: the pages it draws in, as a content script's match pattern;
 * - allFrames: in frames of other sites too, not only in top documents;
 * - style: the frame's own style (hidden, for example);
 * - sandbox: a sandboxed frame, whose document's principal is a null principal and so carries
 *   no add-on policy;
 * - when: the name of an event on the page's document that draws it, instead of at once.
 */
async function installFrameAddon({
  matches = "https://example.com/*file_vimma_extension_frame.html*",
  allFrames = false,
  style = "width: 300px; height: 120px; border: 0",
  sandbox = false,
  when = "",
}: {
  matches?: string;
  allFrames?: boolean;
  style?: string;
  sandbox?: boolean;
  when?: string;
} = {}): Promise<ReturnType<typeof ExtensionTestUtils.loadExtension>> {
  const ext = ExtensionTestUtils.loadExtension({
    manifest: {
      browser_specific_settings: { gecko: { id: FRAME_ADDON_ID } },
      content_scripts: [{ matches: [matches], js: ["content.js"], all_frames: allFrames }],
      web_accessible_resources: ["menu.html"],
    },
    files: {
      "content.js": `
        const draw = () => {
          const host = document.createElement("div");
          const root = host.attachShadow({ mode: "closed" });
          const frame = document.createElement("iframe");
          if (${JSON.stringify(!!sandbox)}) frame.sandbox = "";
          frame.src = browser.runtime.getURL("menu.html");
          frame.style = ${JSON.stringify(style)};
          root.append(frame);
          document.body.prepend(host);
        };
        const when = ${JSON.stringify(when)};
        if (when) document.addEventListener(when, draw, { once: true });
        else draw();
      `,
      "menu.html": `<!doctype html><meta charset=utf-8><title>menu</title>
        <input id="search" aria-label="Search the vault">
        <button id="pick">user@example.com</button>
        <button id="other">other@example.com</button>
        <a id="open" href="#vault">Open the vault</a>
        <p id="text">Pick a login</p>
        <script src="menu.js"></script>`,
      "menu.js": `
        for (const id of ["pick", "other", "open"]) {
          document.getElementById(id).addEventListener("click", (e) => {
            e.preventDefault();
            browser.test.sendMessage("activated", id);
          });
        }
        document.getElementById("search").addEventListener("input", () =>
          browser.test.sendMessage("activated", "search"),
        );
      `,
    },
  });
  await ext.startup();
  return ext;
}

/** The add-on's frame in `browser`'s fixture page, once its document is in and laid out. */
async function frameAddonFrame(browser: XULBrowserElement): Promise<BrowsingContext> {
  let frame: BrowsingContext | undefined;
  await TestUtils.waitForCondition(() => {
    frame = browser.browsingContext?.children.find(
      (c) =>
        (c as CanonicalBrowsingContext).currentURI?.spec.endsWith("/menu.html") &&
        !!(c as CanonicalBrowsingContext).currentWindowGlobal?.documentPrincipal?.addonPolicy,
    );
    return !!frame;
  }, "the add-on's frame is in the page");
  const found = frame as BrowsingContext;
  await SpecialPowers.spawn(found, [], () =>
    ContentTaskUtils.waitForCondition(
      () => content.document.readyState === "complete",
      "the menu has loaded",
    ),
  );
  // A mouse event sent to a frame the page has not laid out yet fails (#1810).
  await SpecialPowers.spawn(browser, [], () => content.document.body.getBoundingClientRect());
  return found;
}

/** A window's place on the screen. */
type ScreenPlace = { mozInnerScreenX: number; mozInnerScreenY: number };

/**
 * Clicks `selector` in `frame` as the user's mouse does, through the parent: the press reaches
 * the chrome window before the page, as a real one does (a click sent in the content process
 * never does). Waits until focus is in that frame.
 */
async function clickInFrame(selector: string, frame: BrowsingContext) {
  const browser = frame.top.embedderElement as XULBrowserElement;
  // A click reaches a tab only once Firefox's tab switch has shown it, 300 to 400 ms after it was
  // selected on the macOS runner (docs/runbook/testing.md).
  await TestUtils.waitForCondition(
    () => !!browser.browsingContext?.isActive,
    "the tab switch shows the tab",
  );
  const { x, y } = await SpecialPowers.spawn(frame, [selector], (sel) => {
    const r = (content.document.querySelector(sel) as Element).getBoundingClientRect();
    const at = content as unknown as ScreenPlace;
    return {
      x: at.mozInnerScreenX + r.left + r.width / 2,
      y: at.mozInnerScreenY + r.top + r.height / 2,
    };
  });
  const box = browser.getBoundingClientRect();
  const chrome = window as unknown as ScreenPlace;
  EventUtils.synthesizeMouse(
    browser,
    x - chrome.mozInnerScreenX - box.left,
    y - chrome.mozInnerScreenY - box.top,
    {},
    window,
  );
  await TestUtils.waitForCondition(
    () => Services.focus.focusedContentBrowsingContext === frame,
    "focus is in the frame",
  );
}

/**
 * Focuses `selector` in `frame` from the frame's own script, with no input of the user's, and
 * waits until focus is in that frame.
 */
async function focusInFrame(selector: string, frame: BrowsingContext) {
  await SpecialPowers.spawn(frame, [selector], (sel) =>
    (content.document.querySelector(sel) as HTMLElement).focus(),
  );
  await TestUtils.waitForCondition(
    () => Services.focus.focusedContentBrowsingContext === frame,
    "the script focused the frame",
  );
}
