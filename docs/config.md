# config.toml reference

Every setting `~/.config/vimma/config.toml` takes, with its default and what it does. A setting
you leave out keeps its default, and a change applies within 2 seconds of saving. How the file
works, and what happens when it has a mistake, is in the [guide](guide.md#configtoml).

Every key, the prefix and the leader can be remapped: `[keys]` and `[modal.<mode>]` below show
how, and [Default bindings](bindings.md) lists every action with its default keys.

**unset** means a setting has no value until you give it one. A table whose second column is
**Example** does not exist until you add it; its values show what each key takes.

A top-level `import` line, before the first table, reads other files as parts of the same
config: `import = ["keys.toml", "?local.toml"]`. Each takes the tables below, and
`config.toml` has the last word ([Several files](guide.md#several-files)).

## Keys and modes

### `[keys]`

| Key       | Default                  | What it does                                                   |
| --------- | ------------------------ | -------------------------------------------------------------- |
| `prefix`  | `"ctrl+b"`               | the prefix: prefix+c means ctrl+b, then c                      |
| `new_tab` | `["prefix+c", "ctrl+t"]` | an action's keys, in place of its defaults; ctrl+b ? lists all |

### `[modal]`

| Key              | Default       | What it does                                                            |
| ---------------- | ------------- | ----------------------------------------------------------------------- |
| `leader`         | `" "`         | what `<leader>` means in bindings such as `"<leader>ff"` (" " is space) |
| `timeout_ms`     | `800`         | how long a sequence like gg waits for its next key (0–10000 ms)         |
| `hint_chars`     | `"asdfghjkl"` | link-hint letters, the first ones most used (2 or more, no capitals)    |
| `hint_filter`    | `"label"`     | "text": letters filter hints by their text, numbers pick                |
| `insert_editing` | `true`        | in text fields ctrl+w, ctrl+u, ctrl+h delete; ctrl+j, ctrl+m: Enter     |

### `[modal.normal]`

Bindings by mode, in angle-bracket notation (`<C-d>` is ctrl+d): normal, insert, visual, command,
hint, element, help, panel, index, resize and pdf (the PDF viewer).

| Key            | Default      | What it does                                                              |
| -------------- | ------------ | ------------------------------------------------------------------------- |
| `"gt"`         | `"tab.next"` | a default: g t goes to the next tab                                       |
| `"<leader>ff"` | unset        | one of yours: leader f f opens the goto picker (example: `"goto.picker"`) |

### `[unbind]`

Each mode keeps a key that leaves it, and normal mode one for the : line and one for the key list:
removing the last is an error until another key has that action.

| Key      | Default | What it does                                                              |
| -------- | ------- | ------------------------------------------------------------------------- |
| `all`    | `false` | true removes every default binding: the keys are the file's               |
| `normal` | `[]`    | default bindings removed in normal mode, or "all"; one such line per mode |

### `[commands]`

Names for command lines: :browse below runs its line when typed, bound to a : key or in a chain. A
name is lower-case letters, digits and _, not one of Vimma's commands or actions.

| Key      | Example                                      | What it does      |
| -------- | -------------------------------------------- | ----------------- |
| `browse` | `"wsnext \| tabrename WS-Browse \| tabline"` | up to 16 commands |

### `[firefox]`

| Key       | Default | What it does                                                            |
| --------- | ------- | ----------------------------------------------------------------------- |
| `disable` | `"all"` | Firefox's own shortcuts that are off: "all", or a list of keys          |
| `enable`  | `[]`    | Firefox's shortcuts given back as Firefox runs them, such as ["ctrl+j"] |

### `[addons.keys]`

Keys for an add-on's popup or one of its commands, in Vimma's key notation.

| Key                                           | Example         | What it does       |
| --------------------------------------------- | --------------- | ------------------ |
| `"uBlock0@raymondhill.net"`                   | `["<leader>u"]` | the add-on's popup |
| `"keepassxc-browser@keepassxc.org/fill_totp"` | `["prefix+o"]`  | one command        |

### `[sites."docs.google.com"]`

Per site: a host covers its subdomains; the most specific table wins. None by default.

| Key         | Example    | What it does                                                              |
| ----------- | ---------- | ------------------------------------------------------------------------- |
| `insert`    | `"always"` | text fields take insert mode: "auto" (when detected), "never" or "always" |
| `unbind`    | `["t"]`    | keys the page gets instead of Vimma; esc and the prefix stay Vimma's      |
| `sleep`     | `false`    | its tabs never go to sleep on their own                                   |
| `tab_color` | `"red"`    | its tabs in the tab line and side panel: a workspace color                |

See also: [Every key is yours](guide.md#every-key-is-yours), [Named
commands](guide.md#named-commands), [Default bindings](bindings.md), [Normal and insert
mode](guide.md#normal-and-insert-mode), [Link hints](guide.md#link-hints), [PDF
viewer](guide.md#pdf-viewer), [Firefox's own shortcuts](guide.md#firefoxs-own-shortcuts), [Keys a
site keeps](guide.md#keys-a-site-keeps).

## Panes, look and browsing

### `[panes]`

| Key          | Default     | What it does                                                              |
| ------------ | ----------- | ------------------------------------------------------------------------- |
| `max`        | `8`         | most panes a workspace shows (1–16); past it a new split is refused       |
| `max_splits` | `9`         | most splits a workspace keeps (1–9)                                       |
| `layout`     | `"dwindle"` | where ctrl+b enter splits: "dwindle" (longer side) or "manual" (right)    |
| `main_size`  | `60`        | the main pane's share in the main-* layouts, in percent (20–80)           |
| `new_tab`    | `"alone"`   | a tab opened in a split: "alone" beside it, or "pane" in the focused pane |

### `[theme]`

| Key              | Default       | What it does                                                                     |
| ---------------- | ------------- | -------------------------------------------------------------------------------- |
| `source`         | `"omarchy"`   | "omarchy" follows Omarchy where installed; "file" always uses name               |
| `name`           | `"vimma"`     | the built-in palette: "vimma", vimma.dev's colors, dark and light                |
| `appearance`     | unset         | "system", "dark" or "light" variant; unset, :theme sets it (example: `"system"`) |
| `font`           | `"monospace"` | the font of Vimma's interface: font names, separated by commas                   |
| `font_size`      | `13`          | px, 9 to 32: the command line and pickers; the other text in proportion          |
| `hint_font_size` | unset         | px, 9 to 32: link-hint labels; unset, 11/13 of font_size (example: `16`)         |

### `[theme.colors]`

| Key                  | Default | What it does                                                                           |
| -------------------- | ------- | -------------------------------------------------------------------------------------- |
| `mode`               | unset   | "dark" or "light": keeps the palette so, over [theme] appearance (example: `"dark"`)   |
| `accent`             | unset   | focus rings, the NORMAL badge, matched letters, the logo's V (example: `"#2cf5d2"`)    |
| `selection`          | unset   | a selected row in pickers, the command line and the panel (example: `"#1a3a36"`)       |
| `muted`              | unset   | borders, and the gap between split panes (example: `"#2a4444"`)                        |
| `background`         | unset   | the side panel, the start page and Firefox's pages (example: `"#0a1213"`)              |
| `dark_background`    | unset   | the status bar, command line, pickers and notices (example: `"#0a0e0f"`)               |
| `darker_background`  | unset   | the darkest surface; no Vimma surface uses it (example: `"#0a0b0c"`)                   |
| `lighter_background` | unset   | a raised surface; no Vimma surface uses it (example: `"#0e1b1c"`)                      |
| `foreground`         | unset   | text (example: `"#c2d6d3"`)                                                            |
| `dark_foreground`    | unset   | secondary text, such as a sleeping tab (example: `"#7f9a96"`)                          |
| `light_foreground`   | unset   | light text; no Vimma surface uses it (example: `"#dbeae8"`)                            |
| `bright_foreground`  | unset   | emphasised text: the page title, a selected row (example: `"#f5fffd"`)                 |
| `red`                | unset   | terminal red; errors, the prefix badge (example: `"#ff6b6b"`)                          |
| `yellow`             | unset   | terminal yellow; warnings, COMMAND badge, Omarchy's link hints (example: `"#f2c94c"`)  |
| `orange`             | unset   | terminal orange; the HINT badge (example: `"#f59e5b"`)                                 |
| `green`              | unset   | terminal green; success, the INSERT badge (example: `"#9be37a"`)                       |
| `cyan`               | unset   | terminal cyan; the HELP badge (example: `"#5cc8f0"`)                                   |
| `blue`               | unset   | terminal blue; the PANEL badge (example: `"#7b9cf5"`)                                  |
| `magenta`            | unset   | terminal magenta; link hints (built-in palette), VISUAL badge (example: `"#ff4fb8"`)   |
| `brown`              | unset   | terminal brown; the RESIZE badge (example: `"#a67c52"`)                                |
| `bright_red`         | unset   | terminal bright red; no Vimma surface uses it (example: `"#ff8f8f"`)                   |
| `bright_yellow`      | unset   | terminal bright yellow; no Vimma surface uses it (example: `"#ffdd7a"`)                |
| `bright_green`       | unset   | terminal bright green; a temporary tab's marker (example: `"#c0f29e"`)                 |
| `bright_cyan`        | unset   | terminal bright cyan; no Vimma surface uses it (example: `"#9af2e2"`)                  |
| `bright_blue`        | unset   | terminal bright blue; the INDEX badge (example: `"#a9c0ff"`)                           |
| `bright_magenta`     | unset   | terminal bright magenta; the ELEMENT badge (example: `"#c79bf0"`)                      |
| `split_1`            | unset   | split 1's color in the panel and picker (example: `"#ff8800"`)                         |
| `split_2`            | unset   | split 2's color in the panel and picker (example: `"#ff8800"`)                         |
| `split_3`            | unset   | split 3's color in the panel and picker (example: `"#ff8800"`)                         |
| `split_4`            | unset   | split 4's color in the panel and picker (example: `"#ff8800"`)                         |
| `split_5`            | unset   | split 5's color in the panel and picker (example: `"#ff8800"`)                         |
| `split_6`            | unset   | split 6's color in the panel and picker (example: `"#ff8800"`)                         |
| `split_7`            | unset   | split 7's color in the panel and picker (example: `"#ff8800"`)                         |
| `split_8`            | unset   | split 8's color in the panel and picker (example: `"#ff8800"`)                         |
| `split_9`            | unset   | split 9's color in the panel and picker (example: `"#ff8800"`)                         |
| `logo_text`          | unset   | the logo's "imma"; unset: white on dark, text color on light (example: `"#8a8a8a"`)    |
| `hint_background`    | unset   | link-hint labels; unset: magenta (built-in) or yellow (Omarchy) (example: `"#1e3a8a"`) |
| `hint_text`          | unset   | link-hint letters, as given; unset: picked to read on the label (example: `"#ffffff"`) |
| `hint_typed`         | unset   | the hint letters typed so far (underlined); unset: as hint_text (example: `"#f2c94c"`) |

### `[ui]`

toolbar, bookmarks_toolbar, pdf_outline, tabline and urlbar_position apply at startup and when their
line changes, so ctrl+b u, ctrl+shift+b and :tabline last until then. At notice_ms 1500 a notice
stays 3 s to 10 s by its length, an error at least 6 s.

| Key                 | Default    | What it does                                                                         |
| ------------------- | ---------- | ------------------------------------------------------------------------------------ |
| `toolbar`           | `"hidden"` | Firefox's toolbar, address bar included: "hidden" or "shown"                         |
| `bookmarks_toolbar` | unset      | "shown", "hidden" or "newtab"; unset, hidden until ctrl+shift+b (example: `"shown"`) |
| `pdf_outline`       | `"shown"`  | a PDF's outline as it opens: "shown", or "hidden" until Tab                          |
| `tabline`           | `"auto"`   | the tab line: "auto" (with 2 or more tabs), "always" or "off"                        |
| `tabline_width`     | `14`       | each tab name's width in the tab line: 4–60 columns, or "auto"                       |
| `tabline_mouse`     | `false`    | true: a click on a tab line entry selects, a double click closes                     |
| `notice_ms`         | `1500`     | notices' base time in ms (500–6000); times scale with it                             |
| `urlbar_position`   | `"top"`    | where the address bar opens: "top", "center" or "bottom"                             |

### `[statusbar]`

| Key        | Default    | What it does                                                                |
| ---------- | ---------- | --------------------------------------------------------------------------- |
| `tab`      | `true`     | false drops the bar's tab number and title while the tab line shows them    |
| `progress` | `"off"`    | page load progress: "off", "line", "percent" or "both" (Firefox's estimate) |
| `show`     | `"always"` | "auto" hides the bar while a loaded page is read; "always" keeps it         |

### `[downloads]`

| Key      | Default   | What it does                                                              |
| -------- | --------- | ------------------------------------------------------------------------- |
| `notice` | `true`    | false: no notice when a download ends; the status bar still shows it      |
| `notify` | `"plain"` | desktop notification when away: "plain", "names" (with the file) or "off" |

### `[files]`

Local files whose extension is listed open in the tab as text instead of as a download, for file://
addresses only; a file whose first bytes hold a NUL byte still downloads.

| Key               | Default                                                                                                                                                                                                               | What it does                                                               |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `text_extensions` | `["toml", "yaml", "yml", "ini", "conf", "cfg", "env", "lock", "json5", "jsonc", "sql", "rb", "pl", "pm", "php", "fish", "nu", "ps1", "bat", "cmd", "m4", "desktop", "ts", "mts", "cts", "tsx", "jsx", "dart", "srt"]` | extensions without the dot; a list here replaces this one, [] turns it off |

### `[panel]`

| Key       | Default      | What it does                                                             |
| --------- | ------------ | ------------------------------------------------------------------------ |
| `numbers` | `"absolute"` | side panel rows: "absolute" (tab numbers), "relative" (for 4j), "hybrid" |

### `[scroll]`

| Key    | Default | What it does                                         |
| ------ | ------- | ---------------------------------------------------- |
| `step` | `60`    | how far j, k, h and l scroll, in CSS pixels (1–2000) |

### `[private]`

| Key         | Default  | What it does                                                            |
| ----------- | -------- | ----------------------------------------------------------------------- |
| `placement` | `"swap"` | "swap" takes this window's place (Hyprland, macOS); "window": beside it |

### `[bookmarks]`

| Key            | Default       | What it does                                                          |
| -------------- | ------------- | --------------------------------------------------------------------- |
| `root`         | `"workspace"` | where the bookmarks panel starts: "workspace", "toolbar" or "all"     |
| `bookmarklets` | `"none"`      | who may run bookmarklets: "none", "user" (you) or "agent" (asks you)  |
| `write_back`   | `"all"`       | changes saved to bookmarks.toml: "all", "vimma" (Vimma's own), "none" |

### `[search]`

Search engines. None by default.

| Key       | Example        | What it does                                                     |
| --------- | -------------- | ---------------------------------------------------------------- |
| `default` | `"DuckDuckGo"` | an installed engine's name or "@gh" (below); wins at every start |

### `[search.aliases]`

Typed as @gh before the words: address bar, :open, :tabnew.

| Key  | Example                            | What it does                               |
| ---- | ---------------------------------- | ------------------------------------------ |
| `gh` | `"https://github.com/search?q=%s"` | a URL with one %s becomes an engine        |
| `w`  | `"Wikipedia (en)"`                 | an installed engine's name gets this alias |

### `[tabs]`

| Key                   | Default    | What it does                                                       |
| --------------------- | ---------- | ------------------------------------------------------------------ |
| `sleep_after`         | `120`      | minutes unseen before a tab sleeps (5–10080); 0: never             |
| `sleep_on_low_memory` | `true`     | false: Firefox never unloads tabs when memory runs low             |
| `close_last`          | `"picker"` | closing the last tab: "picker", "new_tab", "ask", "quit" or "keep" |
| `search_closed`       | `"last"`   | closed tabs in tab search: "last" (after open), "ranked" or "off"  |
| `new_tab`             | `"end"`    | where a new tab opens: "end", "after" or "before"                  |

### `[[tab_rules]]`

Tab colors and names by domain or URL prefix: the first rule that matches and sets a color wins,
over a tab_color in [sites], and so does the first that sets a name; a rename wins over a rule's
name. None by default.

| Key      | Example                               | What it does                                               |
| -------- | ------------------------------------- | ---------------------------------------------------------- |
| `url`    | `"https://github.com/vimma-browser/"` | a URL prefix; file: and about: pages too                   |
| `color`  | `"green"`                             | its tabs in the tab line and side panel: a workspace color |
| `domain` | `"*.corp.example"`                    | in place of url, as in [[routes]]; *. for subdomains only  |
| `prefix` | `"[GH] "`                             | text before the page's title; suffix: after it             |
| `suffix` | `" · gh"`                             | a rule may have both, and a color                          |
| `label`  | `"calendar"`                          | in place of the page's title; not with prefix or suffix    |

### `[passwords]`

save and fill_on_load are Firefox's own saved passwords (about:logins); a change made in Settings
wins over them. manager and fill_command are for the login key (gl, ctrl+b s).

| Key            | Default  | What it does                                                          |
| -------------- | -------- | --------------------------------------------------------------------- |
| `save`         | `true`   | false: never offer to save, fill or list a saved login                |
| `fill_on_load` | `true`   | false: a saved login fills only when you pick it in the field's list  |
| `manager`      | `"auto"` | "browser", a manager such as "bitwarden", or an add-on id             |
| `fill_command` | `""`     | the add-on's command the key runs; empty: the known one, or its popup |

### `[updates]`

Every 12 hours Vimma asks updates.vimma.dev for a newer version, naming only the update channel and
the platform.

| Key             | Default | What it does                                                           |
| --------------- | ------- | ---------------------------------------------------------------------- |
| `check`         | `true`  | false stops every update check, even when this file has a mistake      |
| `release_notes` | `true`  | false: no release notes page after an update; :whatsnew still opens it |

See also: [Several splits](guide.md#several-splits), [Picking a tab during a
split](guide.md#picking-a-tab-during-a-split), [Layouts](guide.md#layouts), [Colours and
themes](guide.md#colours-and-themes), [Hiding the toolbar](guide.md#hiding-the-toolbar), [Firefox's
Bookmarks Toolbar](guide.md#firefoxs-bookmarks-toolbar), [Tab line](guide.md#tab-line), [Tab
colours](guide.md#tab-colours), [Downloads](guide.md#downloads), [Local text
files](guide.md#local-text-files), [Side panel](guide.md#side-panel), [Private
workspace](guide.md#private-workspace), [Bookmarks](guide.md#bookmarks), [Bookmarks in a
file](guide.md#bookmarks-in-a-file), [Search engines](guide.md#search-engines), [Sleeping
tabs](guide.md#sleeping-tabs), [Saved passwords](guide.md#saved-passwords),
[Updates](guide.md#updates).

## Workspaces and routing

### `[workspaces.work]`

Workspaces in ctrl+b ) order, each a Firefox container. None by default. Colors: gray, yellow,
orange, red, pink, purple, violet, blue, cyan, green. Icons: circle, fingerprint, briefcase, dollar,
cart, vacation, gift, food, fruit, pet, tree, chill, fence.

A workspace named work (1 to 32 characters).

| Key     | Example                   | What it does                                         |
| ------- | ------------------------- | ---------------------------------------------------- |
| `color` | `"gray"`                  | the container's color, from the list above           |
| `icon`  | `"circle"`                | the container's icon, from the list above            |
| `home`  | `"https://intra.example"` | opens when you go to the workspace and it has no tab |

### `[[routes]]`

Which workspace a link opens in: the first rule that matches wins. None by default. A routes.toml
beside this file, when it exists, holds them (and [routing]) instead.

| Key         | Example                    | What it does                                                     |
| ----------- | -------------------------- | ---------------------------------------------------------------- |
| `domain`    | `"github.com"`             | github.com and its subdomains; "*.corp.example": subdomains only |
| `app`       | `"slack"`                  | links that program opens; with domain, both must match           |
| `workspace` | `"work"`                   | the workspace the link opens in                                  |
| `url`       | `"file:///home/me/notes/"` | a URL prefix in place of a domain, for file: and about: pages    |

### `[routing]`

| Key                 | Example  | What it does                                                     |
| ------------------- | -------- | ---------------------------------------------------------------- |
| `default_workspace` | `"work"` | links from programs that no rule matches; unset, Firefox guesses |

See also: [Workspaces](guide.md#workspaces),
[Routing](guide.md#routing-which-workspace-a-link-opens-in).

## AI agents

### `[mcp]`

AI agents over MCP (any MCP client), only in the agent workspace.

| Key                       | Default                     | What it does                                                                    |
| ------------------------- | --------------------------- | ------------------------------------------------------------------------------- |
| `enabled`                 | unset                       | unset: :mcp on and :mcp off set it; set here, it always wins (example: `false`) |
| `workspace`               | `"agent"`                   | the agent workspace's name; not "private"                                       |
| `ask_timeout`             | `50`                        | seconds a request waits for your answer, then is denied (10–300)                |
| `grant_minutes`           | `0`                         | a bare a: 0 grants until the agent quits, else that many minutes                |
| `grant_max_minutes`       | `480`                       | the longest grant a count before a gives, in minutes (1–1440)                   |
| `max_read_chars`          | `200000`                    | the most text one page read returns, in characters (1000–500000)                |
| `notify`                  | `true`                      | notify of agents' questions and task ends while Vimma is hidden                 |
| `download_dir`            | `"<downloads>/vimma-agent"` | where agent downloads are saved; never opened                                   |
| `download_max_mb`         | `200`                       | agent downloads larger than this are refused, in MB (1–4096)                    |
| `clamav_max_age_days`     | `7`                         | days before ClamAV definitions stop counting a file clean (1–90)                |
| `open_per_minute`         | `15`                        | new tabs an agent may open a minute (1–600)                                     |
| `load_per_minute`         | `60`                        | pages an agent may load into its open tabs a minute (1–600)                     |
| `max_tabs`                | `6`                         | tabs one agent may hold open; an open past it is refused (1–30)                 |
| `ask`                     | `"start"`                   | "start" asks once a task; "sends" also at each form and site                    |
| `api_per_minute`          | `120`                       | API reads (apis/) of one agent or service a minute (1–600)                      |
| `api_propose`             | `"ask"`                     | "off" refuses an agent's proposal of an API for apis/                           |
| `save_max_chars`          | `500000`                    | the most characters in a file the agent saves (1000–5000000)                    |
| `record_max_minutes`      | `30`                        | :api record stops after this many minutes (1–120)                               |
| `record_max_requests`     | `1000`                      | :api record stops after this many requests (10–5000)                            |
| `recorded_reads_per_day`  | `1000`                      | reads a recorded service may make a day (1–5000)                                |
| `recorded_writes_per_day` | `200`                       | its writes a day; 0 allows none (0–1000)                                        |
| `sites`                   | `[]`                        | hosts that skip the new-site question; checkpoints ask                          |

### `[agent]`

Vimma's own agent (ctrl+b i). A model you pick in its window is added here, never a key.

| Key            | Default   | What it does                                                                          |
| -------------- | --------- | ------------------------------------------------------------------------------------- |
| `default`      | unset     | the provider new conversations use (unset: the first one picked) (example: `"local"`) |
| `local_only`   | `false`   | true refuses every model that is not on this machine                                  |
| `max_running`  | `3`       | how many tasks run at once (1–10)                                                     |
| `max_steps`    | unset     | tool calls before a task stops (unset: no limit; 1–100000) (example: `500`)           |
| `max_tokens`   | `2000000` | tokens before a task stops; cache reads 1/10 (1000–100000000)                         |
| `max_cost`     | `2`       | a task stops at this cost, with prices set (above 0, up to 1000)                      |
| `keep_days`    | unset     | delete conversations unused this long (1–3650 days); unset, kept (example: `30`)      |
| `keep_results` | unset     | tool results kept whole (0: all); unset, 20 local, 6 hosted (example: `6`)            |
| `tools`        | unset     | "core": the tools most tasks use, in short texts; unset, "full" (example: `"core"`)   |
| `help`         | `true`    | a question that names Vimma may search this build's guide                             |

### `[[agent.providers]]` for a model behind an API

A model behind an API, one table each; never its key.

| Key         | Example                       | What it does                                                     |
| ----------- | ----------------------------- | ---------------------------------------------------------------- |
| `name`      | `"local"`                     | what default and the model picker call it (1–32 characters)      |
| `kind`      | `"openai"`                    | "openai" (OpenAI-compatible API) or "anthropic" (Messages API)   |
| `endpoint`  | `"http://127.0.0.1:11434/v1"` | https://, or http:// on this machine                             |
| `model`     | `"qwen3:14b-ctx32768"`        | the model's name at that endpoint                                |
| `vision`    | `false`                       | true: the model reads images, so the agent gets screenshots      |
| `price_in`  | `3`                           | the price per million input tokens, for max_cost; with price_out |
| `price_out` | `15`                          | the price per million output tokens                              |
| `tools`     | `"full"`                      | this model's tool texts, which win over [agent] tools            |

### `[[agent.providers]]` for an agent CLI

An agent CLI (named by cli below) on its own login.

| Key           | Example         | What it does                                                 |
| ------------- | --------------- | ------------------------------------------------------------ |
| `name`        | `"claude"`      | the provider's name                                          |
| `kind`        | `"cli"`         | an agent CLI: no endpoint, the CLI decides where requests go |
| `cli`         | `"claude-code"` | which CLI: "claude-code", "codex", "gemini" or "vibe"        |
| `model`       | `"sonnet"`      | the CLI's own model option; unset, its default               |
| `max_minutes` | `30`            | the longest one task may run, in minutes (1–1440)            |

See also: [Agent workspace](guide.md#agent-workspace), [Downloads from the agent
workspace](guide.md#downloads-from-the-agent-workspace), [Vimma's own
agent](guide.md#vimmas-own-agent), [Choosing a model for the agent
chat](guide.md#choosing-a-model-for-the-agent-chat), [Using an agent CLI in the chat
window](guide.md#using-an-agent-cli-in-the-chat-window), [Recording a site's
API](guide.md#recording-a-sites-api).
