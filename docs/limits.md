# Known limits

What does not work in Vimma today, and the workaround where there is one. How things work is in
the [user guide](guide.md); planned work is on the
[roadmap board](https://github.com/orgs/vimma-browser/projects/1).

## Features

Pages and keys:

- Pages that take keys outside a text field (games, Google Docs, Figma) lose their plain keys
  and digits to normal mode. Press `i` to pass every key to the page until `Esc`.
- Extension pages (`moz-extension:`), `data:` and `blob:` pages have no normal-mode keys;
  the prefix and chords such as `ctrl+t` still work.
- Firefox's shortcuts on keys Vimma uses (`ctrl+w`, `ctrl+u`, `ctrl+h`, `ctrl+d`, `ctrl+o`,
  `ctrl+i`, `ctrl+k`, `ctrl+b`) are off; the guide lists
  [where each one is now](guide.md#firefoxs-shortcuts-on-vims-keys).
- The command line has no `:set`, ranges or counts, and does not complete URLs. Its history lasts
  until Vimma quits.

Link hints:

- Link hints label only real elements: canvas apps (Google Docs, Figma, maps, games) get no
  hints.
- Cookie banners from TrustArc set their categories with a slider (required, functional,
  advertising): `f` labels its handle, but a label picks no level. Press `Tab` until the handle
  has focus, then the arrow keys move it, and `f` reaches "Submit Preferences".

Element focus:

- Element focus follows the page's elements. A page that draws several paragraphs as one
  element with line breaks gets one label for all of them: focus it, then `v` and copy-mode
  motions narrow the selection.
- Text drawn on a canvas gets no label.
- The PDF viewer gets no labels: copy mode copies from a PDF.
- Element focus holds one block at a time; several blocks are one copy-mode selection (`v` on the
  first, then `}`).
- A focused block's outline follows scrolls and resizes, in the page and in the frames around
  it. When the page moves the block some other way (content loading above it, an animation), the
  outline stays where it was until the next `+`, `-`, `j` or `k`.

A hover (`gh`):

- The page shows the element as under the mouse, but Firefox's own tooltip (an element's
  `title`) and the mouse pointer's shape do not change.
- A page that follows the mouse's position over time (a canvas app, a drag to reveal) sees one
  move to the element's centre.
- One element is hovered at a time: nested menus are one `gh` per level, and a sub-menu stays
  open while its item is inside the hovered parent.
- While the real mouse rests over the page, both the element under it and the hovered one show
  their hover until the mouse moves, which ends Vimma's hover.
- A hovered element the page replaces, moves or recycles (a long list that reuses its rows as
  you scroll) ends the hover.
- A hovered element inside a frame hovers the frame's `<iframe>` element too, without the mouse
  events a real pointer would send it.
- DevTools' "force element state" for `:hover`, set on an element after `gh` hovered it, is
  cleared when the hover ends; one set before is kept.

An agent's hover and keys:

- An agent's hover (`vimma_hover`) sends the page untrusted events, so a page that acts only on a
  real pointer's events (`isTrusted`) ignores them; what the page's style shows on hover still
  appears. A page that reads the pointer's path over time sees one move at the element's centre.
- An agent's key (`vimma_press`) is one of `Enter`, `Escape`, `Tab`, `Space` and the arrows, sent
  to the page as untrusted events. A page that acts only on real keys (`isTrusted`) ignores it,
  and a field gets no text from it.
- Shortcuts with a modifier are out of an agent's reach.

## PDF viewer

- Marks (`m`, `'`) and the jump list inside a PDF last until Vimma quits; they are not saved
  across restarts.
- Pages keep the document's colours: there is no recolouring for a dark theme.
- No SyncTeX: neither forward search from an editor nor `ctrl`+click back to the source.
- pdf.js's sidebar does not show, so its page thumbnails and its attachments and layers views
  are not reachable; Vimma's outline (`Tab`) is the outline, and an attachment entry in it is not
  opened.
- While a PDF is still downloading, the viewer's toolbar shows Firefox's colours; it takes the
  theme once pdf.js has the document.
- A PDF opened from a `blob:` or `data:` address (a site's in-page "open PDF" button often
  makes one) has Vimma's prefix keys but none of the PDF keys, the page count or the outline;
  download it and open the file.
- A PDF that a page shows inside itself (in a frame, `<embed>` or `<object>`) keeps the page's
  keys; open the PDF in its own tab.

## Copy mode

- Copy mode works in the frame that has focus (click a frame first) and the caret does not move
  from one frame into another.
- `w` and `b` are Firefox's word steps: `w` stops at the end of a word, not at the start of the
  next. `e`, `W`, `B` and `E` are exact: the guide lists [where each stops](guide.md#copy-mode).
- Text inside text fields is not part of the page's selection: focus the field and use
  `ctrl+c`.

## Tabs and window

- Firefox's "List all tabs" is unavailable while the tab strip is hidden; tab search
  (`ctrl+b g`) lists every tab instead.
- Showing the tab strip again has no Settings switch: set `vimma.ui.tabstrip.hidden` to `false`
  in `about:config`.

## Workspaces (by design)

- A workspace's container keeps cookies, site data and site permissions apart. History,
  bookmarks, saved passwords, form history and the downloads list are shared by every workspace:
  the address bar suggests other workspaces' history, and a saved password autofills in all of
  them.
- A [temporary container](guide.md#temporary-containers) is not private browsing: form history,
  saved passwords, downloads and HSTS entries are shared with the rest of Vimma, and its cookies
  and cache stay on disk until its last tab closes or, after a crash, until the next start.
- On Linux, `about:logins` shows, copies and exports saved passwords without asking for
  a password unless a primary password is set: Firefox has no system password prompt there
  (bug 1527745). Without a primary password, the saved logins in the profile folder are readable
  by any program running as you ([Saved passwords](guide.md#saved-passwords)).
- Tabs in hidden workspaces keep running and playing audio; Vimma does not unload them.
- A tab that shares your camera, microphone or screen cannot be hidden, so it stays visible in
  other workspaces while it shares.
- Extensions that hide or show tabs (`tabs.hide`) conflict with workspaces.
- There is one [private workspace](guide.md#private-workspace), and it is a second window, not a
  part of the Vimma window. On Hyprland Vimma hides it in `special:vimma` when you are not using
  it, but `hyprctl clients` and other tools still see both windows. Links from other apps never
  open in it.
- In the private workspace, Firefox does not open its "Save password?" prompt: as in any private
  window, it shows only the key icon in the address bar, so `y` and `n` have no prompt to
  answer.
- With the toolbar hidden, the default, that key icon is out of sight too; show the toolbar
  (`ctrl+b u`) and click the key icon to save the password.
- [Routing rules](guide.md#routing-which-workspace-a-link-opens-in) do not move a page's own
  navigation or the links a page opens.

App rules do not recognise every link from another program:

- **A program that has exited** before its link arrives is not recognised.
- **On Linux,** they do not recognise links from Flatpak or other sandboxed apps, from apps that
  open links through the desktop portal (Ghostty's link clicks), or from apps started through
  systemd (`uwsm app`).
- **Behind a terminal multiplexer's server** (tmux, zellij or a detached herdr), the names end
  at the multiplexer: a rule for the terminal behind it does not match.
- **On macOS,** a link a command-line tool opens itself with `open` or `osascript` (without
  `BROWSER=vimma-open`) carries no names, nor does Handoff.
- **On macOS,** when two links from different apps start Vimma at once, the first window's tab
  carries no names.

## Bookmarks

- Tags, keywords, separators, sorting and editing a bookmark's address need Firefox's Library
  (`ctrl+shift+o`).
- `data:` bookmarks are listed but do not open from Vimma. Bookmarklets (`javascript:`
  bookmarks) run only when `[bookmarks] bookmarklets` in `config.toml` allows it; they are off
  by default ([Bookmarks](guide.md#bookmarks)).

## Add-ons

- Only toolbar-button popups open from Vimma. Address-bar buttons, sidebars and an add-on's
  context-menu entries need Firefox's own UI.
- An add-on's shortcut on a key Vimma binds never reaches the add-on; rebind one of the two.
- The login key fills at once only from Firefox's saved logins and from a manager with a fill
  command (Bitwarden, KeePassXC-Browser). For a manager without one (1Password, Proton Pass and
  the others of the guide's table) it opens the popup, and you pick the login there, or labels
  the manager's list when that list is already open under the field.
- A menu an add-on draws in the page that never takes keyboard focus (Proton Pass's list of
  logins) is reached with hints only (`f`, or the login key while the list is open), not with
  `Down` and `Enter`.
- A page can embed an add-on's own page in a frame and move focus into it from script. The
  status bar then shows INSERT and your keys go to that frame, never to the page, until `Esc`.
- What a manager does with several logins for a site, a locked vault or a first use on a site
  is the manager's own, as is whether `Esc` closes a menu it drew in the page.
- The login key counts Firefox's saved logins for the field's address, its `http:` twin and its
  parent hosts down to the site's domain. A login saved only on a sibling host
  (`accounts.example.com` used on `www.example.com`) is not counted, and the key says there is
  no saved login: focus the field (`gi`) and press `Down` to see Firefox's list.

## Panes

- Panes are resized from the keyboard only: dividers cannot be dragged, and tabs cannot be
  dropped onto a pane.
- A pinned tab cannot be shown in a pane; Vimma unpins a tab before it joins a split.
- Every visible pane's page stays live and uses memory and CPU, up to `[panes] max` panes
  (default 8; lower it on a small screen) in a workspace.

## Privacy, security and services

- Only the AppImage and the tarball (from 0.1.16) update themselves. The `.deb`, the `.rpm`, the
  Arch package and macOS only notify: they show the new version and the command for your install.
  The tarball's updater downloads complete updates only (no partial MARs).
- `:whatsnew` carries the notes of the newest 20 releases; when the releases since you last
  looked go further back, the page links to the full changelog on GitHub. A link written in a
  note shows as its text.
- No download reputation: Google's download lists and file checks are open only to Mozilla's own
  key, so "Block dangerous downloads" adds nothing beyond the Safe Browsing site lists.
- No crash reporter: Vimma sends nothing; a crash leaves whatever record the system keeps (a core
  dump where systemd-coredump keeps them, a `.ips` report on macOS).

## Agents (MCP)

What an agent connected over MCP (`vimma-ctl mcp`) cannot see or do, tool by tool, and what a
grant does not cover. How agents work is in the guide's [agent workspace](guide.md#agent-workspace).

### What an MCP agent reaches

- An MCP agent (`vimma-ctl mcp`) reaches only the agent workspace: it cannot see or act on tabs
  in your other workspaces or in private windows.
- Full control (`:control on`) is a wider grant: a program that can read Vimma's control token
  reaches every workspace. While MCP is on, Vimma asks you before each such connection
  ([security model](security/01-control-socket.md#1-control-socket-ctlvimmacontrolsysmjs)).
- The agent's name in a question (`claude-code`) is what the agent says it is; Vimma cannot check
  it. Grants belong to the connection, and `:mcp` shows the program that started it.
- Each agent tool's own approvals, sandbox and timeouts are its own; Vimma neither reads nor
  changes them. What an agent does outside Vimma, with its shell and files, is up to that tool
  ([what Vimma protects](guide.md#what-vimma-protects-and-what-it-does-not)).

An agent's tabs:

- One agent holds at most `[mcp] max_tabs` tabs it opened (6 by default, at most 30), counting
  the tabs their pages opened. A comparison of more pages at once needs a higher number in
  `config.toml`.
- Vimma closes an agent's tabs two minutes after its tool quits, so a tool that reconnects later
  than that, as after a long sleep, finds them gone.
- Which tabs an agent opened is kept in memory: after a restart, no agent may close a tab it
  opened before, and none is closed for it.
- A tab you open from an agent's page (a link opened in a new tab) counts as the agent's, since
  it was opened from one of its tabs.
- Pages in the agent workspace open no pop-up, so a page loaded over HTTP there loses its
  `Cross-Origin-Opener-Policy`, which Firefox refuses in such a tab. A page that also sends
  `Cross-Origin-Embedder-Policy` is not cross-origin isolated there: it has no
  `SharedArrayBuffer`.

### Reading a page and naming its elements

- `vimma_read_page` leaves out the text of SVG graphics, an SVG link's own text included, as
  Firefox's page extractor does.
- A page with blocks of HTML inside an SVG link is read as plain text, without its links, in
  every format, because the extractor fails on such a link's markdown.

Names and images in a list:

- `vimma_elements` names an element that shows only images by at most its first 16 images.
- It gives an image's file name (`image`) only for an `img` or an image button whose address is
  `http` or `https`, cut at 64 characters. A CSS background image or an SVG `image` gives none.
- An SVG shape is named by its own title or its nearest group's, never by `text` drawn beside it.

Regions:

- `vimma_elements` with `region` in `kinds` lists a region only when its box is at least 48 by
  48 CSS pixels and it shows on screen, at most 200 regions a frame.
- It gives a region's caption or first heading cut at 200 characters, never its body.
- A region's image is the part on screen; a taller one is taken a screen at a time, scrolling
  with `vimma_keys` in between.
- A nameless element's `at` is its box on screen, cut to the viewport, in whole CSS pixels of the
  top frame.

Inspecting an element:

- `vimma_inspect` gives an element's box in CSS pixels of its own frame's viewport, so the box of
  an element in a frame is not where it is on the page; the result says when it is in a frame.
- It gives at most 30 `aria-` attributes, saying how many it left out, each value cut at 200
  characters and a link's address at 2,048.
- It knows a sensitive field as `vimma_fill` does ([Filling fields](#filling-fields-for-an-agent)),
  so it gives every `aria-` attribute of a custom widget that is no form field, such as a `div`
  with `role="textbox"`, even one that holds a value the page typed there.

### The count of elements off screen

`vimma_elements` says how many elements are above and below the screen.

- **Counted:** buttons, fields, links and the elements a page marks as clickable (a role, a
  `tabindex`, an `onclick`).
- **Not counted:** those that only a script's listener or a pointer cursor makes clickable,
  elements in shadow trees, and those of a frame that is itself off screen.
- **Stopping early:** it reads at most 5,000 elements a frame, counted or skipped, for at most
  50 ms, and then says "at least".
- **Beyond scrolling:** it leaves out what scrolling the page cannot bring into view: placed
  before the page's start or past its end, or in a `position: fixed` layer.
- **Fixed layers:** it tells a fixed layer only by `position: fixed` on the element or an
  ancestor. So a fixed element inside an ancestor that a `transform`, `filter`, `perspective`,
  `will-change` or `contain` makes its containing block, which scrolls with the page, is left
  out too.
- **Scrolling boxes:** an element inside a box the page scrolls is counted by where it is on the
  screen.
- **Frames:** a frame counts against its own viewport. Elements below a frame's own scroll are
  counted as below while scrolling the page may not bring them into view, and those of a tall
  frame partly on screen may be missed.

### Finding elements off screen

`vimma_elements` with a `query` finds off screen what
[the count](#the-count-of-elements-off-screen) counts, by the same rules.

- **Left out, as in the count:** elements that only a script's listener or a pointer cursor
  makes clickable, elements in shadow trees, a frame that is itself off screen, and what only
  hovering does something with.
- **Left out, as beyond a person's scrolling:** elements behind the page's modal dialog, inert,
  taking no pointer events, clipped away by a box that does not scroll (a collapsed menu or
  carousel slide), or placed before the page's start.
- **Covered elements:** one covered by something else is listed, since that shows only once it is
  in view, where a step on it is refused.
- **What is matched:** an element off screen is matched by its text, caption and name, not by a
  label, which it gets only once listed.
- **How many:** it lists at most 50 matches off screen, of all frames together, and counts the
  rest.
- **Stopping early:** each frame reads at most 5,000 elements for at most 200 ms, matching
  included and checked between elements, and then says it stopped.
- **Far away:** an element more than 1,000,000 pixels from the screen is not listed.
- **Frames:** a match in a frame is placed above or below by where its box is on the page's
  screen, which for a frame's own scroll may not say which way to scroll the page.

### Matching an element by words

- A match (`match` on `vimma_activate`, `vimma_fill`, `vimma_press` and `vimma_hover`) takes
  words of at most 200 characters.
- It searches what `vimma_elements` with those words would list, so it shares that list's 50
  matches off screen and its per-frame limits: a page with more matches, or whose search stopped
  early, is refused as several matches.
- Several matches give at most 10 candidate lines, and none to a connection that may not list
  the page.
- A match waits at most 10 s for its page to finish loading, and is refused on a page still
  loading after that.
- An agent tool's short tool list (`tools = "core"`) names `match` in the click and fill
  descriptions but leaves its schema out, to stay within that list's size.

### Screenshots for an agent

- `vimma_screenshot` captures the viewport only, never the whole page.
- Only http and https pages are captured.
- No animated image or recording of a task is made.

What is never captured:

- **A filled secret.** A screenshot is refused while a password or payment card field on screen
  has a value. A card number the page copies into other text, or draws on a canvas, is not
  recognised, nor one the user or the page shows only for the moment of the drawing.
- **A page with a data: or blob: frame**, which Vimma cannot check.
- **A page with a frame of an extension in it**, shown or hidden. An add-on that keeps a frame
  of its own in every page, as some password managers do in a login field, leaves the agent no
  screenshot there.

What an extension draws in the page's own document is not told apart from the page and is
captured.

With `label`, the image is one element:

- It is cut at the element's box as `vimma_elements` listed it, with a 16-pixel margin. A box
  partly off screen is cut at the screen's edge.
- An element the page moved in place since the list, without scrolling (an expanding menu above
  it, a banner that pushed the page down), is shown where it was.
- The refusals cover only a scroll, zoom or resize of the top frame, a list over 2 minutes old,
  and an element the page hid or removed.

With `save_as`, the image is saved:

- It is a PNG of at most 16 MiB, at most 1,280 pixels wide (1,024 without `full`), of the
  viewport only, as the image the call would return.
- It counts against the 5 saves a minute and 50 a connection of every agent file, and is asked
  every time.

### Batches and waits

- `vimma_batch` runs its steps one after another, never two at once.
- It runs no further step once its results pass 4 MB. Each step's result is as long as that
  tool's alone, so a batch of several whole-page reads can be longer than an agent tool takes in
  one result, and that tool may cut it.
- A step that names no tab works in the last tab an earlier step named or opened, never in a tab
  that a click opened.
- With `return: "last"` the steps before the last one that ran come back as one line each, so a
  step whose page text the agent needs goes last or in a call of its own.

With `each`:

- The steps run once for each of at most 30 values, 60 steps in all, within 180 s and at most
  4 MB of argument text once the values are put in.
- A value fills in only the `{name}` places of the steps' text, never a tool or an argument's
  name.
- A step that waits out a per-minute limit spends the batch's time, so a batch that meets a
  limit twice may stop before its last value.
- A step waits for a limit at most 3 times, and only a page tool's step. A `vimma_api_call` step
  that a service's pause or the loop breaker refuses stops the batch, so the agent reads why.

Waiting for a page:

- `vimma_wait` looks at the page about every 250 ms for at most 30 s, so a text that shows for a
  shorter moment can be missed.
- Its text is the top document's rendered text (`innerText`), as a read of the page gives it:
  text drawn on a canvas or in an image, an SVG document's own text and a frame's text are not
  seen.
- Its `query` sees only elements on screen, in the frames a list reaches, as `vimma_elements`
  does, and each look is given 2 s to answer.
- A page that changes its address (a new page, or a script's `history.pushState`) or loads again
  while it waits ends the wait as changed.

### Filling fields for an agent

- **One-time codes and passwords.** `vimma_fill` knows a one-time-code field by its
  `autocomplete="one-time-code"` only, and a password field by its type (or a past type, or dots
  drawn by the page). A text field merely labelled "Password" or "Code" is filled like any
  other, with its value shown in the question.
- **A secret in a rich text editor.** A rich text editor, which has no type, is known as a secret
  by its English name or placeholder (password, PIN, one-time or verification code, card number,
  CVC), an `autocomplete` attribute or dots: one named in another language is filled.
- **Which editors it sets.** `vimma_fill` sets a rich text editor whose own element
  `vimma_elements` lists (a `contenteditable` region). An editor that edits a whole frame
  (`designMode`) or draws its text on a canvas is not listed as a field, and an editor that
  ignores the browser's insertion is reported as having put the value back.
- **An editor's text in a form.** Text it inserts in an editor counts as text that any form of
  the page sends and that a script's button sends, also from another frame of the tab. A fill in
  another frame while a click's question waits is not caught by that question.

### The console an agent reads

- **What Firefox keeps.** `vimma_console` returns what Firefox still keeps: the last 250 console
  messages of any kind per content process, shared with the other tabs of the same site, and the
  last 1,000 console calls per page. On a busy page older ones may be gone.
- **Frames.** It reads at most 100 frames of a page. Each frame answers its newest 100 entries
  of the asked levels, so a page that logs a great deal with `console.log` can push its older
  logs out of a read with `levels`.
- **Blocked requests.** A request blocked before it is sent (by the page's content security
  policy, CORS or mixed-content rules) is reported as a script error, not as a failed request.
  Request and response bodies and headers are never read.
- **Cleared consoles.** A page can empty its own console calls with `console.clear()`.
- **Frames without Vimma's actor.** A frame Vimma's actor does not cover (a data: or blob:
  document) adds only what Firefox logged for it in the parent process.

Its redaction of secrets goes by the parameter's or key's name and the value's shape (a bearer
credential, a JSON Web Token, a well-known service's key, a card number that passes the Luhn
check):

- A secret under another name or of another shape (a key inside percent-encoded JSON, the second
  word of an unquoted value) is returned as the page wrote it.
- A value that only looks like one (a parameter named `keyword`, a 16-digit order number that
  passes the Luhn check, or whose first or last digits do) is hidden too.

With `requests: "all"`:

- It lists at most the newest 100 of a tab's last 100 requests that did not fail and last 100
  failed ones (a redirect's hop is not among them).
- Requests are logged only while MCP is on, so a request made before MCP was turned on, or one a
  service worker makes for the page, is not listed.
- A secret in an address's path rather than in a named parameter is returned as the page wrote
  it.

### An agent's plan

- `vimma_plan` takes a task of at most 120 characters on one line and at most 10 sites, and asks
  at most 6 times a minute for each agent.
- Each site is a public host name. A plan that names `localhost`, a single-label name, a common
  local suffix, a name under no public domain, a public suffix or an address of numbers is
  refused, so such a site asks on its own unless `[mcp] sites` lists it.
- A public name that leads to your own network (a router's name under a real top-level domain
  such as `fritz.box`, or a service such as `nip.io` that answers with any address) is taken as
  a site.
- The task is the agent's own words. Vimma shows it and does not check that the agent's steps
  fit it, so a step on a site of the plan that has nothing to do with the task runs as any step
  on a task site.

### What a grant does not cover

A grant covers every agent tool until it ends (by default, when the agent quits), but for:

- showing you a page;
- running a bookmarklet;
- a dangerous download, one ClamAV could not fully check or checked with outdated definitions
  (without ClamAV nothing is checked, and that alone does not ask) or one a page started by
  itself;
- the checkpoint of sending a form with text or personal details, or one whose fields Vimma
  cannot read whole.

Text or personal details are free text, a name, an email address, a phone number, an address, a
birth date, a username or organisation, a password, a payment card or one-time-code field, or a
file.

Forms under a grant:

- **A form of only the page's own values** (hidden fields, numbers, dates, checkboxes, choices
  from its lists, none of them personal details): a click that sends it runs under the grant,
  whatever that does on the server, such as deleting or unsubscribing.
- **A fill that sends a form** always asks.
- **Not free text:** a search field (`type=search`), a number, date or other non-text field that
  is not a personal detail, whatever value the agent fills in, and a short number typed into a
  text field (up to three digits, with decimals, such as a quantity, but also a three-digit
  code).
- **Copied text.** Text a page's script copies into hidden fields before the click is not seen
  either.

`a always here` on a form's question lets the same button on the same site send up to 50 more
times without asking until the grant ends, whatever text or personal details its later forms
send. These still ask:

- a password, card, one-time-code or file field;
- a form with more than 64 fields besides hidden ones;
- a value too long for Vimma to read whole (over 1024 characters);
- a form whose fields Vimma could not read.

### A payment step and the hand-off

A payment step is refused for every agent and its tab handed to you; no answer or grant lets an
agent pay.

- **How paying is recognised.** By a payment card field the page shows, in any frame, or by the
  pressed button's or followed link's words (a fixed list in six languages) on a page that
  states a total with an amount in a currency.
- **A checkout that shows neither** runs unasked under a grant: such as a one-button checkout
  whose button is an icon with no name or says `Continue`, or whose page states no total in a
  currency.
- **A payment provider's or bank's site** loaded from such a button runs unasked too, up to that
  site's own card fields or pay button
  ([checkpoints](guide.md#checkpoints-sending-a-form-and-paying)).
- **A script's button.** A button whose script sends data without a form, and whose words do not
  say it pays, is an ordinary click.
- **The total.** The total the hand-off notice quotes is what the page states, and a total drawn
  as an image, or split across elements, is not seen.

The hand-off:

- The hand-off holds the agents' acting calls in that tab only until you have been there, a page
  has loaded and you have left it; after that, an agent may act in it again.
- A page that opens a link in a named window from an agent's click elsewhere loads into a tab
  the hand-off does not know of.
- A form whose password, card or one-time-code field holds a value, or whose file field holds a
  file, is handed to you in the same way when an agent tries to send it.
- A form whose fields Vimma could not read (a page's own form component, or a page that adds to
  what its form sends) is not judged to hold one and asks as a form.
- A sign-in that a page's script sends without a form is not recognised.

### API descriptions and sign-in

- [APIs for agents](guide.md#apis-for-agents) take OpenAPI 3.0 or 3.1 and Swagger 2.0
  descriptions in JSON only, never YAML.
- File uploads, binary replies and streams are not supported, and GraphQL only for a
  [recorded site](guide.md#recording-a-sites-api).
- A published service's API signs in with no token, with one token in a header or a query
  parameter, or with a user name and password as basic authentication.
- There is no OAuth sign-in: a service that signs in only with OAuth takes an access token you
  paste, until that token expires.
- A site's cookies are sent only to a site you recorded.
- `base` cannot be a local address or name, so a service on your own network is reachable only
  through its pages, and the check of the address a name resolves to does not see through a
  proxy.
- A body that takes one of several shapes shows the agent its first 24, and a find's line names
  the first and as many more as fit in 1,000 characters.
- An operation whose path the description writes with a query other than up to four fixed
  `name=value` pairs, or with a fragment that is not one word, is left out. One whose fixed
  pair's name looks like a credential (`access_token=…`) cannot be called.

### API calls and saved replies

- A `GET` that changes something, on a service that misuses the method, runs as a read, under
  the agent's grant.
- What an agent reads with your token can leave in the address of a page it opens later, as page
  text can.
- An API write's question cuts each value at 40 columns; `:mcp request` shows the whole body.
- `:mcp log` keeps the last 500 requests of the API tools (finding, calls and proposals) and the
  last 100 other agent requests, in memory only; older rows are gone.
- The rates of API calls, a service's pause after it asks Vimma to wait (at most 5 minutes) and
  the loop breaker's pause are held in memory. A restart forgets them, and an agent that
  reconnects starts with fresh rates of its own, while each service's rates hold across agents.

Saving a reply:

- `save_as` saves JSON replies of at most 5 MiB each, into a file of at most 20,971,520
  characters for one reply.
- A reply nested deeper than 64 levels is refused, and so is a `.csv` file of more than
  2,000,000 cells for a reply.
- A `save_as` counts against the 5 saves a minute and 50 a connection of a file Vimma's own
  agent saves.
- `save_as` follows a service's `Link: rel="next"` pages only under the service's `base`, over
  `https`, for at most 20 pages, 50 MiB of replies, 10,000,000 values and 5 minutes, into a file
  of at most 104,857,600 characters and, as `.csv`, 10,000,000 cells; these limits are fixed.
- A service that pages by a cursor or a page number in its body or query, without a `Link`
  header, is saved one page a call.
- A `.csv` file that `save_as` writes without `fields` has the first object's keys as its
  columns, so a key that only later objects have is left out: name the columns with `fields`, or
  save `.json`.
- A number beyond 2^53, such as a 64-bit id, is written rounded.

### What a recording holds

- An agent asks for a recording of a site's API (`vimma_api_record`) at most 3 times a minute
  and 10 times on one connection or in one task of a conversation. After your `n`, it is not
  asked about that site again until that task or connection ends.
- One recording runs at a time, and it records every agent tab on the site, so a second agent at
  work on the same site meanwhile is recorded too (shapes only).
- A recording cannot reach data that a site's pages get as HTML or React Server Components, nor
  a search that runs on another company's host (Algolia, Klevu and the like). It counts those
  requests, names the three other hosts with the most of them, and the agent uses the site's
  pages for that part.
- It cannot tell a search host from a tracker's by its name.

[A recorded site's API](guide.md#recording-a-sites-api) holds what Vimma saw the site's pages do
while you recorded, and nothing else:

- Only JSON requests a page's script makes are recorded, on the site's own hosts. A site that
  renders its pages on the server, or talks over a WebSocket, leaves nothing to record.
- A recording stops after 30 minutes or 1,000 requests, and a recorded service makes at most
  1,000 reads and 200 writes a day (`[mcp] record_max_minutes`, `record_max_requests`,
  `recorded_reads_per_day`, `recorded_writes_per_day`; no value turns a cap off). Its reads
  run at the rates of a published service's, its writes at most one a second.
- A seen list is held in memory: quit Vimma before keeping its operations and the site is
  recorded again.
- A part of a path made of letters only that the recording saw with fewer than three values,
  such as a search word or a user name in an address, is kept in the description, and in
  the operation's id, as it is.
- A recorded service cannot be renamed or refreshed, a reply cannot be saved with `save_as`,
  and nothing is called on a schedule or in the background.

### Calling a recorded API

- A site that signs its requests, checks a device fingerprint or answers with a challenge
  fails the first call, and the agent goes back to its pages.
- A token the page computes or changes before sending, one shorter than 8 characters and one
  read from inside a list are not recognised, so a write that needs one fails the same way.
- Vimma checks that the call's container holds a cookie for the site, not that you are signed
  in: a call from a container that only visited the site is sent signed out.
- A `GET` that changes something, on a site that misuses the method, runs as a read under the
  grant.
- The words that keep ordering and paying out of a recording, and those that withhold `m`, are
  lists, mostly English, and never complete. An order request worded otherwise is recorded as a
  write, which runs under the agent's grant as other writes do, and asks before it is sent only
  with `[mcp] ask = "sends"`.
- A site that asks for a TLS client certificate gets the one you picked for it in that
  container, as its pages there do. When you picked none, Firefox shows its certificate picker,
  also for a call an agent made. A profile without a personal certificate sends none.
- After a call, the recorded site's pages in that container cannot reach your local network
  until Vimma quits.
- A site may not allow automated use at all, and may restrict an account for it.

### Site notes

Site notes are behind `vimma.feature.agent_site_notes` while they are measured.

- They keep at most 6 lines and 400 characters a site, for at most 200 sites.
- A line not confirmed for 90 days and a site not used for 180 days go.
- A site's search address is noted only when it is https (plain http on your own machine), has
  one parameter, a path of at most 64 characters of letters, digits and `._~/-`, and a parameter
  name of at most 24. So a site whose search takes two parameters, or a path outside that set,
  gets no search note.

## Vimma's own agent

What the chat window, its models and the agent CLIs it runs cannot do. How it works is in the
guide's [Vimma's own agent](guide.md#vimmas-own-agent).

Models and cost:

- The [model bench](agent-bench.md) is all Vimma says about models, and it ran only local models
  on one laptop CPU: a 35B mixture-of-experts model completed the ten-item shopping list in 17
  minutes, and the smaller ones completed few or none of their lists.
- Whether a local model calls tools well depends on the model and the server running it.
- A local address may itself forward to a hosted model. The window goes by the address alone:
  it says `stays on this machine` for `127.0.0.1` on the port of Ollama (11434), LM Studio
  (1234) or the llama.cpp server (8080), whatever answers there, and `local endpoint` for any
  other address on this machine.
- Token counts are the provider's; a server that reports none is estimated from the characters
  sent.
- Cost is shown, and `max_cost` applies, only for a provider with `price_in` and `price_out` in
  `config.toml`, in whatever currency those are.

Conversations and the window:

- Each conversation has a container of its own inside the agent workspace, and no cookie is
  copied into it. A conversation starts signed out, and a site that needs an account is signed
  in to again in each conversation that uses it ([the agent's tabs](guide.md#the-agents-tabs)).
- MCP agents, by contrast, all share the agent workspace's own container, with its cookies and
  logins.
- One exception is yours to make: the calls of a
  [recorded service](guide.md#whose-sign-in-a-call-uses) you allowed it for use the agent
  workspace's sign-in in every conversation, while the conversation's own pages stay signed out.
- A stored reply may quote page text, since the agent writes its replies from what it read.
- While a checkpoint waits in the chat window's slot, the window's keys answer only it: to stop
  the task without answering, run `:agent stop` from outside the window, such as from the page.
- The window does not open in a private window.

Stored conversations and API keys:

On a Linux system without libsecret:

- The key that encrypts stored conversations and API keys is kept in the profile, so they are
  protected as Firefox's saved passwords are: by a primary password if one is set, otherwise
  readable by anything that can read the profile.

On a Linux system with libsecret but no keyring answering (none running, or an unlock prompt
left open for 30 seconds):

- A conversation is stored with the key of Firefox's saved passwords, so it is protected as
  above until its next save after the keyring answers.
- API keys cannot be stored or used while no keyring runs; behind an unlock prompt, storing one
  waits for it.
- With a primary password set and not entered that session, the conversation is kept only until
  Vimma quits, since a save never asks for the password; a line in the conversation says which
  applies.
- A save still waiting for the keyring when Vimma quits is lost; the conversation keeps its
  previous save.

A file the agent saves (`vimma_save`):

- It holds at most `[mcp] save_max_chars` characters (500,000 by default, 1,000 to 5,000,000),
  and an agent saves at most 5 files a minute and 50 in a conversation.
- The `'` Vimma puts before a CSV or TSV cell that starts like a formula shows as part of the
  cell in LibreOffice Calc (checked with 26.8.1.1), which reads only a cell that starts with `=`
  as a formula. Microsoft Excel may read such a file differently after it saves and reopens it.
- The `.xml` check is a scan of the text, so it refuses some harmless files, such as one that
  only mentions the XHTML namespace in a comment.

### Agent CLIs in the chat window

- The window runs Claude Code, Codex, Gemini CLI and Mistral Vibe (checked with Claude Code
  2.1.303, Codex 0.163.0, Gemini CLI 0.66.0 and Mistral Vibe 3.2.9).
- opencode is not offered: opencode 2.0.32 cannot be limited to Vimma's tools alone.
- An agent CLI needs the `vimma-ctl` beside Vimma's binary, which every release has; a build
  from source names its own in `vimma.agent.cli.vimmaCtl`.
- The models the picker lists for an agent CLI are Vimma's own list, not the CLI's: a model the
  CLI no longer takes fails when a task starts, with the CLI's own error.

What Vimma does not control:

- An agent CLI keeps the shell, file and web tools its own settings allow. They are outside
  Vimma's gate: Vimma shows each use but does not approve, refuse or confine it.
- Vimma cannot see where an agent CLI sends the page text it reads, so `local_only` refuses
  every agent CLI.
- The cost an agent CLI reports is its own estimate, at list prices even on a plan, and
  `max_cost` does not apply to it.

A task and what it leaves:

- An agent CLI's next task is given at most 100,000 characters of the pages read before, the
  newest reads first: the rest of an older read is left out, and the CLI reads that page again
  if it needs it.
- A shell command an agent CLI started may outlive a stop, since Vimma stops the CLI's own
  process and not the commands it started.
- A new full-control connection asks only while the task's ticket is live, so such a command can
  use `vimma-ctl send-keys` without a question once the task has ended, if full control is on.
  Keep `vimma.control.enabled` off, or on for a while with `:control on N`, while you use agent
  CLIs.
- An agent CLI runs in a folder in `$XDG_RUNTIME_DIR`, a small in-memory file system, so a CLI
  that writes large files there can fill it.
- Where Vimma falls back to `~/.cache/vimma-agent-cli`, the instruction files in your home
  folder apply to every run, as they do to the CLI in a terminal.

### Mistral Vibe

- **Calls end after a minute.** Mistral Vibe ends a call to an MCP server when the program that
  made it has run 60 seconds, with no setting for it. So a question of a Vibe conversation, a
  checkpoint included, ends unanswered after 50 seconds; the model may ask again.
- A step that itself takes close to a minute (a long `vimma_keys`), or a question in a program
  whose earlier calls took part of the minute, can still be cut off by Vibe.
- **Your MCP servers.** Mistral Vibe has no option that leaves the user's MCP servers out of a
  run: Vimma reads their names from `config.toml` and `config.d/*.toml` in Vibe's folder and
  turns each off by name.
- A server that a plugin, an agent profile or an administrator's file adds is not in those
  files: its first call that ran ends the task.
- **Vibe's settings.** A `VIBE_*` variable in Vimma's environment does not reach the run (but
  `VIBE_HOME`); Vimma sets its own to keep connectors, session logging and those servers off.
- An agent profile, a managed file or an administrator's configuration of Vibe's ranks above
  them: a task whose report says one of them was on all the same fails, and when it was session
  logging, the session may be in Vibe's own logs.
- **The report.** Vibe's model can write in the task's folder, where Vibe writes its report: a
  model that spoils the report leaves the task without its tokens and cost, and the task fails.
- **Finding the tools.** Mistral Vibe's model reaches Vimma's tools only through its tool search
  and its code tool, so each task spends a step or two finding them. Vimma's instructions reach
  it from the task folder's `AGENTS.md` rather than from the MCP server.
  <!-- process-wording: names the instruction file that Vibe reads from a run's folder -->
- Its tokens and cost are known only when the task ends, and a stopped task counts none.

### Gemini CLI and Codex

Gemini CLI:

- It saves each task's conversation, page text included, in its own folder (`~/.gemini/tmp`),
  with no setting to stop it. Vimma deletes it when the task ends, but until then it is on disk,
  unencrypted.
- A crash or a power cut leaves it there until the next start of Vimma (on macOS, which Vimma
  cannot ask whether a process is gone, until a start a day after the task).
- A `projects.json` that is a link is not edited: Vimma's tasks stay listed in it, without their
  folders.
- Vimma relies on Gemini CLI's own layout of that folder (0.66.0): a version that saves
  elsewhere keeps its files until Vimma knows of it.
- Gemini CLI does not report an MCP server that did not start: a task whose `vimma-ctl` failed
  runs without the browser's tools, and no message says why.
- It reports neither its tools nor a cost, and cannot take a message during a task, as Codex.

Codex:

- It reports neither its tools nor its sandbox, so the window says only that its tools are
  `as its configuration allows`.
- It reports no refusal of its own commands, so a command its sandbox stopped still shows as
  run. It reports no cost.
- Codex cannot take a message during a task: one sent then starts the next task once this one is
  done, and is dropped, with a notice, if the task is stopped, fails or meets a limit.
- Vimma turns off each MCP server Codex's configuration lists, its apps and plugins (its
  browser and computer-use tools among them), and its install of a skill's MCP server, for each
  run. A Codex version that adds another way in would keep it until Vimma knows of it; a call it
  reports to another server ends the run.
- Codex's ticket is in its own process's environment: its commands get it set empty, but the
  `notify` and `hooks` programs of its configuration, and another process of yours reading
  `/proc`, could read it while the task runs. It reaches only what the conversation does.

## Compatibility and versions

- Add-ons see the browser name `Vimma` (`runtime.getBrowserInfo().name`), not `Firefox`.
- A Firefox backup cannot be restored into Vimma: Firefox's backup service refuses a different
  app.
- The import wizard's Firefox entry lists only Vimma's own other profiles, not Firefox's, so
  Firefox's data comes over through Sync or exported files
  ([Moving over](guide.md#moving-over-from-firefox-or-chrome)).
- On Linux, the import wizard cannot decrypt the passwords of Chrome and other Chromium-based
  browsers; export them to a CSV file and import that in `about:logins`.

## Platforms and packaging

- Vimma is released for Linux x86_64 and for macOS 15 or later on Apple Silicon. It does not run
  on Windows, and there is no Intel Mac or universal build.
- Vimma is not offered as a Flatpak, and a listing on Flathub is not planned (issue #465). CI
  builds a Flatpak (`dev.vimma.browser`) of each release only to keep that packaging tested,
  and publishes nothing.
- The AUR package `vimma-bin` is not published yet; use Vimma's pacman repository (the guide's
  "Package repositories") or the release's `PKGBUILD`.

On macOS:

- Passkeys stored in macOS (iCloud Keychain) do not work (issue #544).
- Releases 0.1.10 and earlier, and every CI test build, are ad hoc signed rather than notarised:
  macOS asks once, under Privacy & Security, before such a `.dmg` first opens.
- Vimma on macOS shows update notices but does not update itself: run
  `brew upgrade --cask vimma` or install the newer `.dmg` by hand.
- Finder on recent macOS (checked on 27.0.1) opens the mounted `.dmg`'s window at the frame of
  the last Finder window and ignores the size the `.dmg` stores, as it does for Firefox's: a
  small last window can cut off the Applications link, and a large one shows blank space past
  the background.
- Omarchy theming and the Omarchy hook do nothing.
- The normal window hidden while the private workspace is shown still runs its pages (audio
  keeps playing), and scripts still see it: `vimma-ctl state` lists both windows.
- A window in full screen is never hidden, so from full screen the private workspace is a
  fullscreen Space of its own and switching moves between Spaces.

On Omarchy (issue #855):

- `xdg-settings set default-web-browser` fails unless `BROWSER` and `XDG_CURRENT_DESKTOP` are
  cleared for it.
- `omarchy default browser` does not list Vimma.
- A link from another app may not raise Vimma's window, since Omarchy's launcher looks for a
  window named after the command it ran.

The package repositories, the `.deb` and the `.rpm`:

- Vimma's package repositories (apt, dnf, zypper and pacman) carry x86_64 packages only, and
  published releases only: a pre-release is never in them.
- A `.deb` or `.rpm` installed from the release file instead is not updated by `apt upgrade`,
  `dnf upgrade` or `zypper up` until the repository is set up.
- The `.rpm` of a release before 0.1.24 has no signature, and zypper installs it only with
  `--allow-unsigned-rpm`.
- The `.deb`, the `.rpm`, the AppImage and the Arch package mark themselves as package-manager
  installs. So, like Firefox's own packages, they do not warn when the kernel blocks the
  unprivileged user namespaces the content sandbox uses (as Ubuntu 24.04's AppArmor policy does
  for the AppImage and the `.deb`). The sandbox is then weaker without saying so; the tarball
  still warns.

The AppImage:

- The AppImage updates itself by replacing its own file, which keeps its old name
  (`vimma-0.1.0-x86_64.AppImage` can hold 0.3.1); about:vimma shows the real version.
- A directory Vimma cannot write, or an AppImage run from a copy that `--appimage-extract` made,
  gets the manual steps instead.
- The new version runs from the next start, or after `:restart`; Vimma never restarts by itself.
- An AppImage's `:restart` is a quit and a new start of the AppImage. It drops the old process's
  command-line arguments, and brings no tab back when history is cleared on close (it asks
  first).
- It starts nothing when Vimma runs as a systemd service unit that stops its leftover processes
  on exit (a scope, as app launchers use, is fine).

The Nix package:

- The Nix package ([vimma-browser/nix](https://github.com/vimma-browser/nix)) is for
  x86_64-linux only, and Vimma is not in nixpkgs.
- It is checked against the current NixOS stable branch and `nixos-unstable`; an older nixpkgs
  may lack an attribute it needs.
- A flake input's libraries come from the Nix repository's lock unless your configuration makes
  its nixpkgs input follow your own.
- After a Nix update, `:restart` brings back the version already running: quit Vimma and start it
  again to run the new one.
- A rollback to a version older than the one that last opened the profile stops at Firefox's
  prompt that the profile was used by a newer version (the guide's "NixOS and Nix" says how to
  start it anyway).
- A Nix-repository revision pins the SHA-256 of its release's tarball. If a release's files are
  ever replaced after publishing, a lock or a `fetchTarball` that pins an earlier revision holds
  the old hash, and Nix refuses the new tarball once the old one has left your store; update the
  input to its newest revision.
- A `profiles.ini` that an earlier tarball or `.deb` left with an `[Install…]` section sends
  `vimma-ctl` without `--profile` to that install's profile, which need not be the one the Nix
  package opens; pass `--profile` (or set `VIMMA_PROFILE`) then.
