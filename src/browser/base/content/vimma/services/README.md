# `vimma/services/`

Process-wide adjustments to Firefox, each on its own: the app launcher name
(`AppLauncher.sys.mjs`), Mozilla service defaults (`MozillaServices.sys.mjs`), the wake lock
while a video plays (`WakeLock.sys.mjs`), no downloads panel for a download Firefox shows in a
tab of its own (`ViewedDownloads.sys.mjs`), and tabs put to sleep after a time unseen
(`TabSleep.sys.mjs`, which learns the config, the agent connections and the panes on screen
from what `vimma.js` hands its `init`). `Passwords.sys.mjs` sets Firefox's password saving and fill
on page load from `[passwords]`: `ConfigHost` calls it after each read of `config.toml`, and it
sets the last values again as the first window opens. `ApiHost.sys.mjs` holds the services
agents may call, one file each in `apis/` beside `config.toml`, which `config/ConfigHost.sys.mjs` reads and hands it, and
downloads each service's OpenAPI description, which a worker (`api-index-worker.mjs`) converts
into an operation index it caches in the profile.
`ApiRecorder.sys.mjs` records a site's own requests in the agent workspace as a recorded service's
operations, behind `vimma.feature.api_record`: `:api record` (`host/api-ops.mjs`) starts it, a
DevTools NetworkObserver hands it the agent workspace's script-made JSON requests to the site,
and it keeps their shapes as the seen list of a stopped recording, in memory only. It learns MCP's
state, the agent workspace, the caps of `[mcp]`, a page's card fields and the notice from what
`vimma.js` hands its `init`.
`SavedFile.sys.mjs` writes a file of the user's own to the download folder under a name not in
use, mode 0600, and lists it as a finished download: the conversation export
(`agent/AgentExport.sys.mjs`) and `:api export` (`host/api-ops.mjs`) call it.
`end-process.mjs` ends a process Vimma started (an agent CLI, a ClamAV scanner when its run
ends) without leaving the worker's answer uncaught when the process has just exited.

**Entry points:** each module's `init()`, called once by `vimma.js`; the app launcher first,
before anything starts Firefox's shell service. `Passwords.configure()`, called by
`config/ConfigHost.sys.mjs`; `Passwords.init()` is one of the `init()`s `vimma.js` calls.
`ApiHost` has none: ConfigHost hands it the folder's files on each poll, and `host/api-ops.mjs` runs
`:api`. `ApiRecorder.init()` is one of the `init()`s `vimma.js` calls.

**May import (layer 1, [ADR-026](../../../../../../docs/adr/026-module-layering.md)):** `core/` only.

**Read more:** [m0-mozilla-services](../../../../../../docs/specs/m0-mozilla-services.md),
[wake-lock](../../../../../../docs/specs/wake-lock.md), [downloads](../../../../../../docs/specs/downloads.md),
[tab-sleep](../../../../../../docs/specs/tab-sleep.md),
[password-storage](../../../../../../docs/specs/password-storage.md),
[agent-apis](../../../../../../docs/specs/agent-apis.md),
[recorded-apis](../../../../../../docs/specs/recorded-apis.md),
[agent-export](../../../../../../docs/specs/agent-export.md),
[recorded-api-export](../../../../../../docs/specs/recorded-api-export.md).
