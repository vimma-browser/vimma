# `vimma/services/`

Process-wide adjustments to Firefox, each on its own: the app launcher name
(`AppLauncher.sys.mts`), Mozilla service defaults (`MozillaServices.sys.mts`), the wake lock
while a video plays (`WakeLock.sys.mts`), no downloads panel for a download Firefox shows in a
tab of its own (`ViewedDownloads.sys.mts`), and tabs put to sleep after a time unseen
(`TabSleep.sys.mts`, which learns the config, the agent connections and the panes on screen
from what `vimma.js` hands its `init`). `Passwords.sys.mts` sets Firefox's password saving and fill
on page load from `[passwords]`: `ConfigHost` calls it after each read of `config.toml`, and it
sets the last values again as the first window opens. `ApiHost.sys.mts` holds the services
agents may call, one file each in `apis/` beside `config.toml`, which `config/ConfigHost.sys.mts` reads and hands it, and
downloads each service's OpenAPI description, which a worker (`api-index-worker.mts`) converts
into an operation index it caches in the profile.
`ApiRecorder.sys.mts` records a site's own requests in the agent workspace as a recorded service's
operations: `:api record` (`host/api-ops.mts`) starts it, a DevTools NetworkObserver hands it the
agent workspace's script-made JSON requests to the site, and it keeps their shapes as the seen
list of a stopped recording, in memory only. It learns MCP's
state, the agent workspace, the caps of `[mcp]`, a page's card fields and the notice from what
`vimma.js` hands its `init`.
`SavedFile.sys.mts` writes a file of the user's own to the download folder under a name not in
use, mode 0600, and lists it as a finished download: the conversation export
(`agent/AgentExport.sys.mts`) and `:api export` (`host/api-ops.mts`) call it.
`TextFiles.sys.mts` opens local files of `[files] text_extensions` as text: on Linux it writes a
mime.types file into the profile and points `helpers.private_mime_types_file`'s default at it,
and its content sniffer in the parent process declines a listed file whose first bytes hold a
NUL byte; `config/ConfigHost.sys.mts` calls `TextFiles.configure()` after each read.
`end-process.mts` ends a process Vimma started (an agent CLI, a ClamAV scanner when its run
ends) without leaving the worker's answer uncaught when the process has just exited.
`GuideDocs.sys.mts` loads the documents the build carries (the guide, `docs/limits.md` and the
index of their headings) on first use and searches them with core's word search, for
`:help <words>` (`host/guide-ops.mts`) and `about:vimma-guide`.
`StartupSnapshot.sys.mts` copies the list of loaded modules at the first window's first paint
for the startup test (`tests/browser/browser_vimma_startup_modules.ts`); `vimma.js` loads it only
when `browser.startup.record` is true, which that test's manifest sets.

**Entry points:** each module's `init()`, called once by `vimma.js`; the app launcher first,
before anything starts Firefox's shell service. `Passwords.configure()`, called by
`config/ConfigHost.sys.mts`; `Passwords.init()` is one of the `init()`s `vimma.js` calls.
`ApiHost` has none: ConfigHost hands it the folder's files on each poll, and `host/api-ops.mts` runs
`:api`. `ApiRecorder.init()` is one of the `init()`s `vimma.js` calls.

**May import (layer 1, [ADR-026](../../../../../../docs/adr/026-module-layering.md)):** `core/` only.

**Read more:** [m0-mozilla-services](../../../../../../docs/specs/m0-mozilla-services.md),
[wake-lock](../../../../../../docs/specs/wake-lock.md), [downloads](../../../../../../docs/specs/downloads.md),
[tab-sleep](../../../../../../docs/specs/tab-sleep.md),
[password-storage](../../../../../../docs/specs/password-storage.md),
[agent-apis](../../../../../../docs/specs/agent-apis.md),
[recorded-apis](../../../../../../docs/specs/recorded-apis.md),
[agent-export](../../../../../../docs/specs/agent-export.md),
[recorded-api-export](../../../../../../docs/specs/recorded-api-export.md),
[local-text-files](../../../../../../docs/specs/local-text-files.md).
