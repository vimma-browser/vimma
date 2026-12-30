## 24. Local text files (`services/TextFiles.sys.mts`)

A local file whose extension is on `[files] text_extensions` opens in the tab as `text/plain`
instead of being offered for saving, so that `file:///home/ada/.config/vimma/config.toml` shows
its text. On Linux, Vimma writes a mime.types file into the profile whose first line types the
list as `text/plain`, followed by the lines of the file `helpers.private_mime_types_file` named
before (by default `~/.mime.types`), and points that pref's default at it: Firefox's parent
process reads the file before the desktop's MIME database, and answers content processes' type
lookups from it. A content sniffer in the parent process, called on every document load,
declines a listed file whose first bytes hold a NUL byte. macOS reads no mime.types file, so
there the list does nothing yet. Spec: [local-text-files](../specs/local-text-files.md).

**Reach:** the list comes from `config.toml` alone (§8). The sniffer sees the first bytes of
every document load in the parent process, web pages included, and so does a hostile page's
response; a page cannot change the list or the file. The file's lines change the type Firefox
gives a listed extension wherever it looks one up from the file name: a `file:` document, a
frame or a fetch of a local page, a `chrome:`, `resource:` or `moz-extension:` address, and a
file a page's file input is given. The only type the list assigns is `text/plain`, which runs no
script and loads nothing, so none of these gains a capability; a page told `text/plain` for an
uploaded `.toml` learns no more than the file's name tells it.

- LT1. An entry of the list **must** be 1 to 20 ASCII letters, digits, `_`, `+` or `-`, and any
  other entry **must** be left out with a warning naming it, so that no entry can add a line, a
  type or a comment to the mime.types file; the file's one line of Vimma's **must** name the type
  `text/plain` and nothing else, with `txt` first so that a saved text file keeps its `.txt`
  name, before the user's own lines.
  [`an entry with a dot, a slash or over 20 characters is reported by name and left out`](../../packages/vimma-core/test/text-files.test.ts),
  [`one line types the list as text/plain, before the user's own file`](../../packages/vimma-core/test/text-files.test.ts),
  [`the_types_file_is_the_profiles_own_and_its_pref_is_not_saved`](../../tests/browser/browser_vimma_local_text_files.ts),
  [`text_plain_keeps_txt_as_its_first_extension`](../../tests/browser/browser_vimma_local_text_files.ts)
- LT2. The mime.types file **must** be written into the profile, mode 0600, through a temporary
  file, and the pref **must** be set on the default branch, never saved in `prefs.js`, so that a
  value the user gave the pref, or an administrator's lock, wins. An empty list **must** remove
  the file and give the pref its former default back. The user's own file is copied byte for
  byte, as it was when the config was last read, and only when it is a regular file of at most
  1 MiB; a larger one is left out whole, and its lines then stop applying while the list is
  on. A `text/plain` handler the user saves in Firefox's settings while the list is on keeps the
  list's extensions in `handlers.json`; that, too, only ever means `text/plain`.
  [`the_types_file_is_the_profiles_own_and_its_pref_is_not_saved`](../../tests/browser/browser_vimma_local_text_files.ts),
  [`an_empty_list_turns_it_off_and_a_reloaded_list_applies_to_the_next_load`](../../tests/browser/browser_vimma_local_text_files.ts)
- LT3. The sniffer **must** answer only for a document load whose address and original address
  are both `file:` and whose file name has a listed extension, and only with
  `application/octet-stream` when the first bytes hold a NUL byte; for anything else it **must**
  return the empty answer, which leaves Firefox's type, without reading the bytes. It is
  registered only in `net-content-sniffers`, the category `file:` channels call; an http
  document load calls the combined content-and-ORB category (`HttpBaseChannel::CallTypeSniffers`),
  so the scheme check is a second line, which the https test below holds from outside.
  [`first bytes that hold a NUL byte are declined, and text of any length is not`](../../packages/vimma-core/test/text-files.test.ts),
  [`a_listed_file_whose_first_bytes_hold_a_nul_byte_is_offered_for_saving`](../../tests/browser/browser_vimma_local_text_files.ts)
- LT4. The sniffer **must never** throw into a load (an exception leaves the type as Firefox set
  it), and **must not** log, store or send an address or a byte; it keeps no state but the list.
  [`first bytes that hold a NUL byte are declined, and text of any length is not`](../../packages/vimma-core/test/text-files.test.ts)
- LT5. An `http:` or `https:` load **must** keep the type its server sends, and a load with none
  **must** be typed as without the list. Firefox types such a load by its extension only with
  `network.sniff.use_extension`, off by default; a user who turns it on also gets the list's
  `text/plain` for the web.
  [`an_https_page_ending_in_toml_with_type_application_toml_still_downloads`](../../tests/browser/browser_vimma_local_text_files.ts),
  [`an_http_page_with_no_content_type_ending_in_toml_is_typed_as_before`](../../tests/browser/browser_vimma_local_text_files.ts),
  [`an_https_toml_whose_first_bytes_hold_a_nul_byte_is_shown_as_before`](../../tests/browser/browser_vimma_local_text_files.ts)
- LT6. A folder whose name ends in a listed extension **must** stay a folder listing, and an
  unlisted extension **must** keep Firefox's handling.
  [`a_folder_named_with_a_listed_extension_is_still_a_folder_listing`](../../tests/browser/browser_vimma_local_text_files.ts),
  [`an_extension_that_is_not_listed_is_still_offered_for_saving`](../../tests/browser/browser_vimma_local_text_files.ts),
  [`a_txt_html_and_json_file_open_as_they_do_without_the_list`](../../tests/browser/browser_vimma_local_text_files.ts)

- LT7. `:viewsource <path>` (`host/view-source-ops.mts`) **must** open only a local path the
  user typed, under `view-source:`, in a new tab: any scheme but `file:`, and a `file:` address
  with a host, **must** be refused; a missing path, a folder and anything but a regular file (a
  device, a pipe, a socket, which Firefox would read without end) **must** get a notice and open
  nothing; and it **must** open nothing in the agent workspace, whose tabs agents list and read
  (M6), checked again after the file check, so that a later step of a chain or a switch meanwhile
  cannot send the file there (a later step waits for it). The file check is best-effort: a file
  swapped for a device between the check and the load is read by the content process, as a
  typed `view-source:file://…` address would be. It is a command-line command, so a page cannot run it; what it reaches is what typing
  `view-source:file://…` in the address bar reaches. Its path completion lists only the folder
  the typed path names, in the background, shows at most 1,000 of its names, and only in the
  command line's list, which agents cannot read.
  [`another scheme, a file: address with a host and an empty path are refused`](../../packages/vimma-core/test/view-source-path.test.ts),
  [`a_missing_file_a_folder_and_a_device_get_a_notice`](../../tests/browser/browser_vimma_view_source_path.ts),
  [`the_agent_workspace_gets_no_local_file`](../../tests/browser/browser_vimma_view_source_path.ts),
  [`a_chain_that_switches_to_the_agent_workspace_opens_nothing_there`](../../tests/browser/browser_vimma_view_source_path.ts),
  [`viewsource_tilde_opens_the_file_under_view_source`](../../tests/browser/browser_vimma_view_source_path.ts)

What stays as it was: which addresses may open a `file:` URL (§4), the agent workspace (agents
cannot open local files, M6), and the content process a local file runs in. A `text/plain`
document of a local file has the reach every `.txt` file has today. What the mime.types route
changes beyond the tab is listed under Reach, with the tests that hold it:
[`a_listed_file_in_a_frame_of_a_local_page_is_text_too`](../../tests/browser/browser_vimma_local_text_files.ts),
[`a_toml_file_picked_in_a_file_input_reports_text_plain`](../../tests/browser/browser_vimma_local_text_files.ts),
[`a_chrome_address_that_reaches_a_listed_file_is_text_too`](../../tests/browser/browser_vimma_local_text_files.ts).
