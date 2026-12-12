# `vimma/actors/`

The bridge between the browser window and its pages: the JSWindowActor pair. `VimmaChild` runs in
each page's process and does what needs the page's DOM (scrolling, hints, the caret and text
model, text blocks, live grep's matcher and worker, the PDF viewer adapter, the fields an agent
reads and fills). `VimmaParent`, in `host/`, receives its reports in the parent process.

**Entry points:** `VimmaActors.sys.mjs`: `VimmaActors.register(parentURI)` (called by `vimma.js`
with the parent actor's URL) and the functions the host uses to send a request to a page and
await its answer. `AgentActors.sys.mjs`: the same for the agent commands of `ctl/` (`agent*`:
inspect, click, fill, submit, wait, checkpoints, console, screenshots), with the agent's
submission blocker, `submit-marks.mts` (security.md M28), which both import by relative path so
that its marks and its observer stay one instance. `actor-for.mts` finds a frame's actor for
both.

`VimmaFrameHintsChild.sys.mts` is a second actor, with no parent module, for an extension's
frame embedded in a web page (`moz-extension:` documents, which `VimmaChild` never matches): it
answers the parent's `VimmaFrameHints:Collect` with rectangles and kinds, no text, and
`VimmaFrameHints:Press` for a label the user typed (docs/security/13-page-modes.md, K18).
`extension-frame.mts` tells such a frame from its principal, for the hint collection and the host.

The agent's page work in a frame (its listed elements, clicks, fills, submissions, waits and
console reads) is `agent-page.mjs`, which only `VimmaChild` may import (`RESTRICTED` in
`tools/layering/layers.ts`; security.md section 12).

**May import (layer 2, [ADR-026](../../../../../../docs/adr/026-module-layering.md)):** `core/` and the layer 1
folders. Nothing here names a `host/` module, not even in a string: the parent actor, which
only forwards reports to the host, is `host/VimmaParent.sys.mjs`, and `vimma.js` passes its URL
to `register()`.

**Security:** pages are untrusted; what the actors take from them is checked as
[docs/security/](../../../../../../docs/security/README.md) sections 13, 15 and 20 say.

**Read more:** [The life of a keypress](../../../../../../docs/architecture/keypress.md), from "The actor pair"
on.
