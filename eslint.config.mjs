import js from "@eslint/js";
import { transformSync } from "amaro";
import * as espree from "espree";
import globals from "globals";

// TypeScript under tools/ (ADR-025): eslint reads the code Node runs. amaro is the type stripper
// Node itself uses; in strip-only mode it replaces each type with spaces, so lines and columns stay
// those of the .ts file, and it throws on syntax Node cannot erase (an enum, say), which eslint
// reports as a parsing error at that syntax. typescript-eslint's parser is not used: it needs
// TypeScript's JavaScript API, which TypeScript 7 no longer has. Type annotations themselves are
// not linted; tsc checks them (npm run typecheck). ADR-025 lists the limits.
const erasedTypes = {
  meta: { name: "vimma-erased-types" },
  /** @param {string} code @param {import("espree").Options} options */
  parse: (code, options) => {
    let stripped;
    try {
      stripped = transformSync(code, { mode: "strip-only" }).code;
    } catch (e) {
      // amaro counts lines from 1 and columns from 0; eslint reads espree's fields, both from 1.
      const at = /** @type {{ startLine?: number, startColumn?: number }} */ (e);
      if (at.startLine !== undefined && at.startColumn !== undefined)
        Object.assign(at, { lineNumber: at.startLine, column: at.startColumn + 1 });
      throw e;
    }
    return espree.parse(stripped, options);
  },
};

export default [
  {
    ignores: [
      "node_modules/",
      "coverage/",
      "engine/",
      ".surfer/",
      "dist/",
      "reports/",
      ".stryker-tmp/",
      // copies of packages/vimma-core/src, linted there (npm run sync-core)
      "src/browser/base/content/vimma/core/",
      // the browser modules written in TypeScript with their types erased, linted at their .mts
      // source (npm run sync-browser)
      "src/browser/base/content/vimma/erased/",
    ],
  },
  js.configs.recommended,
  {
    files: [
      "**/*.mjs",
      "**/*.js",
      "tools/**/*.ts",
      "packages/vimma-core/src/**/*.ts",
      "packages/vimma-core/test/**/*.ts",
      "src/**/vimma/**/*.mts",
      "tests/browser/**/*.ts",
      "*.config.ts",
    ],
    languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: globals.node },
  },
  {
    // tools/, vimma-core's modules (erased the same way by tools/sync-core.ts, #1246) and tests,
    // the browser modules written as .mts (erased by tools/sync-browser.ts,
    // docs/specs/browser-typescript.md), the mochitests and head files written as .ts (erased by
    // tools/sync-tests.ts, ADR-029; the tests/browser/** block below makes them scripts), and
    // the repository-root configs written as TypeScript (vitest, commitlint)
    files: [
      "tools/**/*.ts",
      "packages/vimma-core/src/**/*.ts",
      "packages/vimma-core/test/**/*.ts",
      "src/**/vimma/**/*.mts",
      "tests/browser/**/*.ts",
      "*.config.ts",
    ],
    languageOptions: { parser: erasedTypes },
  },
  {
    // fast-check 5's `fc.assert`, and the fuzz harness's `fuzz` built on it, return a promise: a
    // call left as a bare statement lets the test finish before the property has run, so its
    // failure lands after the test passed. typescript-eslint's no-floating-promises needs types
    // (above), so this matches the two calls by name.
    files: ["packages/vimma-core/test/**/*.ts", "tools/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "ExpressionStatement > CallExpression[callee.object.name='fc'][callee.property.name='assert']",
          message: "await (or return) fc.assert: it returns a promise since fast-check 5.",
        },
        {
          selector: "ExpressionStatement > CallExpression[callee.name='fuzz']",
          message: "await (or return) fuzz: it returns a promise.",
        },
      ],
    },
  },
  {
    // ADR-005: vimma-core must stay pure. Do not disable this rule.
    files: ["packages/vimma-core/src/**"],
    languageOptions: { globals: {} },
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["resource://*", "chrome://*", "moz-src://*"],
              message: "vimma-core imports nothing from Firefox (ADR-005).",
            },
            {
              group: ["node:*", "fs", "path", "os"],
              message: "vimma-core is host-agnostic; no Node built-ins.",
            },
          ],
        },
      ],
      "no-restricted-globals": [
        "error",
        "ChromeUtils",
        "Services",
        "gBrowser",
        "Cc",
        "Ci",
        "Cu",
        "window",
        "document",
      ],
    },
  },
  {
    // Vendored smol-toml (BSD-3-Clause), generated unchanged from upstream by
    // tools/vendor-smol-toml.ts so updates stay mechanical. The purity rules above still apply;
    // only these two style rules, which upstream's assignment-in-condition loops trip, are off here.
    files: ["packages/vimma-core/src/vendor/**"],
    rules: { "no-cond-assign": "off", "no-useless-assignment": "off" },
  },
  {
    // Chrome-privileged code inside the Firefox window.
    files: ["src/**/vimma/**"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ChromeUtils: "readonly",
        Services: "readonly",
        // XPCOM and file I/O, for system modules (ctl/VimmaControl.sys.mts)
        Cc: "readonly",
        Ci: "readonly",
        Cr: "readonly",
        IOUtils: "readonly",
        PathUtils: "readonly",
      },
    },
  },
  {
    // The JSWindowActor child's base class, a global in the system modules that define actors.
    files: ["src/**/vimma/actors/**"],
    languageOptions: {
      globals: {
        JSWindowActorChild: "readonly",
        // System-module globals the parent side uses to check and open `F` targets.
        BrowsingContext: "readonly",
        Ci: "readonly",
        Components: "readonly",
        // Live grep's matching worker (actors/grep-worker.mts), started by the child.
        ChromeWorker: "readonly",
        // DevTools' pseudo-class locks, for a hover (actors/hover.mts, docs/specs/hover.md).
        InspectorUtils: "readonly",
      },
    },
  },
  {
    // The parent side of the actor pair (ADR-026: it forwards page reports to the host).
    files: ["src/**/vimma/host/VimmaParent.sys.{mjs,mts}"],
    languageOptions: { globals: { JSWindowActorParent: "readonly" } },
  },
  {
    // about:vimma registers its nsIAboutModule factory through the component registrar.
    files: ["src/**/vimma/about/**"],
    languageOptions: { globals: { Components: "readonly" } },
  },
  {
    // about:vimma-tutor registers its nsIAboutModule factory through the component registrar.
    files: ["src/**/vimma/tutor/Tutor.sys.{mjs,mts}"],
    languageOptions: { globals: { Components: "readonly" } },
  },
  {
    // The -vimma-reload-theme command-line handler: registrar, and Cu.isInAutomation.
    files: ["src/**/vimma/omarchy/**"],
    languageOptions: { globals: { Components: "readonly", Cu: "readonly" } },
  },
  {
    // The local text files' content sniffer registers its factory through the component registrar.
    files: ["src/**/vimma/services/TextFiles.sys.{mjs,mts}"],
    languageOptions: { globals: { Components: "readonly" } },
  },
  {
    // Only vimma.js may provide the host's services: the caller's frame, Components.stack.
    files: ["src/**/vimma/host/host-services.{mjs,mts}"],
    languageOptions: { globals: { Components: "readonly" } },
  },
  {
    // The first run creates config.toml, but never under a test harness: Cu.isInAutomation.
    files: ["src/**/vimma/config/ConfigHost.sys.{mjs,mts}"],
    languageOptions: { globals: { Cu: "readonly" } },
  },
  {
    // Agent APIs (docs/specs/agent-apis.md decision 9): the index worker, and test limits read
    // only under a harness (Cu.isInAutomation).
    files: ["src/**/vimma/services/ApiHost.sys.{mjs,mts}"],
    languageOptions: { globals: { ChromeWorker: "readonly", Cu: "readonly" } },
  },
  {
    // The startup test's snapshot (docs/specs/startup-lazy-modules.md, decision 7):
    // Cu.loadedESModules at the first window's first paint.
    files: ["src/**/vimma/services/StartupSnapshot.sys.{mjs,mts}"],
    languageOptions: { globals: { Cu: "readonly" } },
  },
  {
    // Recorded site APIs (docs/specs/recorded-apis.md): a seen list seeded without a recording,
    // only under a harness (Cu.isInAutomation).
    files: ["src/**/vimma/services/ApiRecorder.sys.{mjs,mts}"],
    languageOptions: { globals: { Cu: "readonly" } },
  },
  {
    // The agent APIs' requests (docs/specs/agent-apis.md decision 5): a channel's results and the
    // exception a stream listener throws to stop a decoder.
    files: ["src/**/vimma/services/api-net.{mjs,mts}"],
    languageOptions: { globals: { Components: "readonly" } },
  },
  {
    // The reconnect window before a session's tabs close is shortened only under a harness:
    // Cu.isInAutomation (docs/specs/agent-one-question.md behaviour 17).
    files: ["src/**/vimma/ctl/agent-commands.{mjs,mts}"],
    languageOptions: { globals: { Cu: "readonly" } },
  },
  {
    // Test keys and a test install type are honoured only under a harness: Cu.isInAutomation
    // (docs/specs/m6a-updater.md §4 rule 1).
    files: ["src/**/vimma/updates/VimmaUpdates.sys.{mjs,mts}"],
    languageOptions: { globals: { Cu: "readonly" } },
  },
  {
    // The release notes and the running version a test gives are honoured only under a harness:
    // Cu.isInAutomation (docs/specs/whats-new.md).
    files: ["src/**/vimma/updates/WhatsNew.sys.{mjs,mts}"],
    languageOptions: { globals: { Cu: "readonly" } },
  },
  {
    // Element focus (docs/specs/element-focus.md): `y` serializes a block with the plain-text
    // document encoder (Cu.createDocumentEncoder), and a frame finds its subframe's element by
    // its browsing context.
    files: ["src/**/vimma/actors/block.{mjs,mts}"],
    languageOptions: { globals: { BrowsingContext: "readonly", Cu: "readonly" } },
  },
  {
    // An agent submission's test hook is read only under a harness: Cu.isInAutomation
    // (docs/security/12-agents-mcp.md M28).
    files: ["src/**/vimma/actors/VimmaChild.sys.{mjs,mts}"],
    languageOptions: { globals: { Cu: "readonly" } },
  },
  {
    // An agent's press dispatches its mouse events through the page's own dispatchEvent with
    // Xrays waived, so the page sees them untrusted (docs/security/12-agents-mcp.md M26; #1321).
    files: ["src/**/vimma/actors/page-events.{mjs,mts}"],
    languageOptions: { globals: { Cu: "readonly" } },
  },
  {
    // The PDF viewer's adapter waives Xrays on pdf.js's application object after its principal
    // check and hands it exported callbacks (docs/security/20-pdf-viewer.md section 20, V1 and V3).
    files: ["src/**/vimma/actors/pdf-view.{mjs,mts}"],
    languageOptions: { globals: { Cu: "readonly" } },
  },
  {
    // Agent pages launch no app: the component registrar wraps the external-protocol chooser
    // (docs/security/12-agents-mcp.md M10).
    files: ["src/**/vimma/ctl/AgentPages.sys.{mjs,mts}"],
    languageOptions: { globals: { Components: "readonly" } },
  },
  {
    // Agent downloads (docs/specs/vimma-mcp.md decision 31): the registrar wraps the helper-app
    // dialog, and a download's browsing context says which tab and container it came from.
    files: ["src/**/vimma/ctl/AgentDownloads.sys.{mjs,mts}"],
    languageOptions: { globals: { BrowsingContext: "readonly", Components: "readonly" } },
  },
  {
    // vimma_console (docs/specs/mcp-forms.md F22, F24): a failed request's channel status, and
    // whether a tab whose request log is kept still exists.
    files: ["src/**/vimma/ctl/AgentConsole.sys.{mjs,mts}"],
    languageOptions: { globals: { BrowsingContext: "readonly", Components: "readonly" } },
  },
  {
    // about:vimma-setup registers its nsIAboutModule through the component registrar, and is
    // never offered under a test harness: Cu.isInAutomation (docs/specs/first-run-setup.md).
    files: ["src/**/vimma/setup/SetupHost.sys.{mjs,mts}"],
    languageOptions: { globals: { Components: "readonly", Cu: "readonly" } },
  },
  {
    // The -vimma-from and held-link command-line handlers: the component registrar, and
    // Cu.createCommandLine for a held link opened as a remote command line's (#1898).
    files: ["src/**/vimma/workspaces/WorkspaceRouter.sys.{mjs,mts}"],
    languageOptions: { globals: { Components: "readonly", Cu: "readonly" } },
  },
  {
    // The about:home, about:newtab and about:welcome stand-ins: the component registrar (#863).
    files: ["src/**/vimma/start/StartPage.sys.{mjs,mts}"],
    languageOptions: { globals: { Components: "readonly" } },
  },
  {
    files: ["src/**/vimma/**/*.js"],
    languageOptions: { sourceType: "script" },
  },
  {
    // The site suite's probes: functions sent over the DevTools protocol and run in a page
    // (content*) or in the browser window (chrome*), never in Node (docs/specs/site-compat.md).
    files: ["tools/sites/probes.ts"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ChromeUtils: "readonly",
        Services: "readonly",
        Cc: "readonly",
        Ci: "readonly",
        gBrowser: "readonly",
      },
    },
  },
  {
    // The promo video's fixture pages' script: a web page (a module), in Firefox.
    files: ["tools/promo/fixtures/*.js"],
    languageOptions: {
      globals: { ...globals.browser, mozInnerScreenX: "readonly", mozInnerScreenY: "readonly" },
    },
  },
  {
    // The agent bench shop's page script: a classic script in a web page, in Firefox.
    files: ["tests/e2e/fixtures/bench-shop/*.js"],
    languageOptions: { sourceType: "script", globals: { ...globals.browser } },
  },
  {
    // Default-pref files (browser/branding/*/pref/): `pref()` is the only global.
    files: ["src/browser/branding/**/pref/*.js"],
    languageOptions: { sourceType: "script", globals: { pref: "readonly" } },
  },
  {
    // mochitest browser-chrome: runs in the browser window scope.
    files: ["tests/browser/**"],
    languageOptions: {
      sourceType: "script",
      globals: {
        ...globals.browser,
        ChromeUtils: "readonly",
        Services: "readonly",
        Cc: "readonly",
        Ci: "readonly",
        Cr: "readonly",
        Cu: "readonly",
        ContentTaskUtils: "readonly", // inside SpecialPowers.spawn
        NewTabPagePreloading: "readonly",
        add_task: "readonly",
        info: "readonly",
        registerCleanupFunction: "readonly",
        Assert: "readonly",
        BrowserTestUtils: "readonly",
        EventUtils: "readonly",
        SpecialPowers: "readonly",
        SimpleTest: "readonly",
        gBrowser: "readonly",
        gURLBar: "readonly",
        SidebarController: "readonly",
        TestUtils: "readonly",
        PlacesUtils: "readonly",
        L10nRegistry: "readonly",
        FluentResource: "readonly",
        getRootDirectory: "readonly",
        getChromeDir: "readonly",
        getResolvedURI: "readonly",
        IOUtils: "readonly",
        PathUtils: "readonly",
        gTestPath: "readonly",
        WebExtensionPolicy: "readonly",
        ExtensionTestUtils: "readonly",
        openAboutDialog: "readonly",
        // the WebExtension global inside ExtensionTestUtils.loadExtension backgrounds
        browser: "readonly",
        // the content global inside SpecialPowers.spawn callbacks
        content: "readonly",
      },
    },
  },
];
